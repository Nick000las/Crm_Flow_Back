/**
 * @file ADAPTER: base legal LGPD (M15, migration 0028) — a configuração do tenant e a
 * anonimização do lead (pedido do titular).
 */
import { Prisma } from '@prisma/client';

import { registrarPendencias } from '#core/anonimizacao/anonimizacao.js';
import { getTenantClient } from '#core/db/tenantClient.js';

import { ANONIMIZACAO, EVENTOS_PESSOA, TIPOS_EVENTO_LEAD } from '../constants.js';
import { anonimizarEmailsDasPessoas } from './crm-emails.repository.js';
import { anonimizarFormulariosDasPessoas } from './crm-form-ciclo.repository.js';
import { inserirEvento } from './crm-lead-events.repository.js';
import { publicarEventoDaPessoa } from './crm-outbox.repository.js';

const FIRST_RESULT_INDEX = 0;

/**
 * ADAPTER: base legal LGPD (M15, migration 0028) — a configuração do
 * tenant e a anonimização do lead (pedido do titular).
 *
 * @typedef {{ base_legal_padrao: string | null }} ConfigLgpdLinha
 */

/**
 * Sem linha = o tenant nunca salvou (sem base padrão).
 *
 * @param {string} tenantId
 * @returns {Promise<ConfigLgpdLinha | undefined>}
 */
export function buscarConfigLgpd(tenantId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        base_legal_padrao
      FROM
        modulo_crm.crm_lgpd_config
      WHERE
        tenant_id = ${tenantId}::uuid
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

/**
 * @param {string} tenantId
 * @param {{ basePadrao: string | null }} config
 */
export function salvarConfigLgpd(tenantId, { basePadrao }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_crm.crm_lgpd_config (tenant_id, base_legal_padrao)
      VALUES
        (${tenantId}::uuid, ${basePadrao})
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        base_legal_padrao = EXCLUDED.base_legal_padrao,
        updated_at = now()
    `,
  );
}

/**
 * O lead existe (inclusive arquivado ou na lixeira) e já foi anonimizado?
 * `undefined` = não existe neste tenant.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @returns {Promise<{ anonimizado: boolean } | undefined>}
 */
export function buscarSituacaoLgpd(tenantId, leadId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        (anonimizado_em IS NOT NULL) AS anonimizado
      FROM
        modulo_crm.leads
      WHERE
        id = ${leadId}::uuid
        AND tenant_id = ${tenantId}::uuid
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

/**
 * Anonimiza o lead e toda a cadeia dos que foram mesclados nele (A → B → C:
 * a mesma pessoa, na lixeira), numa transação:
 *
 * - lead: nome vira `ANONIMIZACAO.NOME`, as colunas pessoais ficam nulas e
 *   `custom_fields` guarda só os personalizados de `mantidos` (ids);
 * - formulários (FM6): links ativos revogados, respostas sem nenhum valor
 *   (ficam formulário, versão, datas e aceite) e alertas apagados;
 * - atividades: título genérico, sem notas (tipo e datas ficam);
 * - oportunidades: sem título; status, valor e motivo de perda ficam;
 * - histórico: antes/depois dos campos pessoais vira `null` e o `detalhes`
 *   perde o que identifica (nome do mesclado, CNPJ) — o trigger append-only
 *   só deixa com `app.lgpd_anonimizando` ligado nesta transação;
 * - um evento `anonimizado` e a linha no `audit_log` (core, append-only),
 *   ambos sem dado pessoal;
 * - as pendências dos outros módulos (C4, `#core/anonimizacao`): uma por
 *   pessoa da cadeia e por módulo com o gancho `anonimizarTitular`, nesta
 *   mesma transação. O CRM fica de fora (ele mesmo já anonimizou); falhar ao
 *   gravar desfaz tudo.
 *
 * Sem linha (não existe ou já anonimizado) → `null`; o service decide o erro.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {{ autorId: string | null, mantidos: string[] }} opcoes
 * @returns {Promise<{ leads: number, atividades: number, eventos: number } | null>}
 */
export function anonimizarLead(tenantId, leadId, { autorId, mantidos }) {
  const { NOME, TITULO_ATIVIDADE, COLUNAS_PII, CHAVES_PII, DETALHES_PII, GUC } = ANONIMIZACAO;
  const limpar = Prisma.join(
    COLUNAS_PII.map((coluna) => Prisma.sql`${Prisma.raw(coluna)} = NULL`),
    ', ',
  );

  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH RECURSIVE
        mesma_pessoa AS (
          SELECT
            id
          FROM
            modulo_crm.leads
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ${leadId}::uuid
          UNION ALL
          SELECT
            l.id
          FROM
            modulo_crm.leads l
            JOIN mesma_pessoa p ON l.mesclado_em_id = p.id
          WHERE
            l.tenant_id = ${tenantId}::uuid
        )
      SELECT
        l.id::text
      FROM
        modulo_crm.leads l
        JOIN mesma_pessoa p ON p.id = l.id
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND l.anonimizado_em IS NULL
      FOR UPDATE OF
        l
    `;
    const ids = linhas.map((linha) => linha.id);

    if (!ids.includes(leadId)) {
      return null;
    }

    await tx.$queryRaw`
      SELECT
        set_config(${GUC}, 'on', TRUE)
    `;

    // M6.4: antes de o lead perder o e-mail, que acha os da triagem.
    await anonimizarEmailsDasPessoas(tx, tenantId, ids);

    await tx.$executeRaw`
      UPDATE modulo_crm.leads
      SET
        nome = ${NOME},
        ${limpar},
        custom_fields = COALESCE(
          (
            SELECT
              jsonb_object_agg(e.chave, e.valor)
            FROM
              jsonb_each(custom_fields) AS e (chave, valor)
            WHERE
              e.chave = ANY (${mantidos}::TEXT[])
          ),
          '{}'::jsonb
        ),
        anonimizado_em = now(),
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ANY (${ids}::UUID[])
    `;

    // FM6: links revogados, respostas sem valores e alertas apagados.
    await anonimizarFormulariosDasPessoas(tx, tenantId, ids);

    const atividades = await tx.$executeRaw`
      UPDATE modulo_crm.crm_activity
      SET
        titulo = ${TITULO_ATIVIDADE},
        notas = NULL,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id = ANY (${ids}::UUID[])
    `;

    await tx.$executeRaw`
      UPDATE modulo_crm.crm_deal
      SET
        title = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id = ANY (${ids}::UUID[])
        AND title IS NOT NULL
    `;

    // M6.2: limpa o e-mail e eventual erro SMTP (que pode citar o e-mail) do histórico de envios.
    await tx.$executeRaw`
      UPDATE modulo_crm.crm_lembrete_envio
      SET
        destinatario = NULL,
        erro = NULL,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id = ANY (${ids}::UUID[])
        AND (
          destinatario IS NOT NULL
          OR erro IS NOT NULL
        )
    `;

    // Entrada do diff: `{ campo, campoId?, antes, depois }` — personalizado
    // tem `campo = 'customFields'` e o id do campo em `campoId`.
    const eventos = await tx.$executeRaw`
      UPDATE modulo_crm.crm_lead_event
      SET
        diff = COALESCE(
          (
            SELECT
              jsonb_agg(
                CASE
                  WHEN x.item ->> 'campo' = ANY (${[...CHAVES_PII]}::TEXT[])
                  OR (
                    x.item ->> 'campo' = 'customFields'
                    AND NOT COALESCE(x.item ->> 'campoId' = ANY (${mantidos}::TEXT[]), FALSE)
                  ) THEN x.item || '{"antes": null, "depois": null}'::jsonb
                  ELSE x.item
                END
                ORDER BY
                  x.ordem
              )
            FROM
              jsonb_array_elements(diff) WITH ORDINALITY AS x (item, ordem)
          ),
          '[]'::jsonb
        ),
        detalhes = detalhes - ${[...DETALHES_PII]}::TEXT[]
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id = ANY (${ids}::UUID[])
    `;

    // Mesclagem num lead que não é este: o evento de lá guarda o nome do descartado.
    await tx.$executeRaw`
      UPDATE modulo_crm.crm_lead_event
      SET
        detalhes = detalhes - ${[...DETALHES_PII]}::TEXT[]
      WHERE
        tenant_id = ${tenantId}::uuid
        AND NOT (lead_id = ANY (${ids}::UUID[]))
        AND detalhes ->> 'leadDescartadoId' = ANY (${ids}::TEXT[])
    `;

    const resumo = { leads: ids.length, atividades, eventos };

    for (const id of ids) {
      await publicarEventoDaPessoa(tx, tenantId, id, EVENTOS_PESSOA.ANONIMIZADA);
    }

    // C4: os outros módulos apagam o que guardam desta pessoa pelo job do core.
    await registrarPendencias(tx, { tenantId, pessoaIds: ids });

    await inserirEvento(tx, tenantId, leadId, {
      tipo: TIPOS_EVENTO_LEAD.ANONIMIZADO,
      autorId,
      detalhes: resumo,
    });

    await tx.$executeRaw`
      INSERT INTO
        audit_log (tenant_id, usuario_id, acao, entidade, entidade_id, detalhes)
      VALUES
        (
          ${tenantId}::uuid,
          ${autorId}::uuid,
          ${ANONIMIZACAO.ACAO_AUDITORIA},
          ${ANONIMIZACAO.ENTIDADE_AUDITORIA},
          ${leadId}::uuid,
          ${JSON.stringify(resumo)}::jsonb
        )
    `;

    return resumo;
  });
}
