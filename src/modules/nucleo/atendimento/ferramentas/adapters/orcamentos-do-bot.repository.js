/**
 * @file ADAPTER: `modulo_atendimento.orcamentos_do_bot` (migration 0181, S2-D04): o vínculo entre o
 * orçamento do CRM que o bot montou ou enviou e a conversa, a rodada, a chamada de ferramenta e
 * (no envio) a mensagem. Append-only. Toda query passa por `getTenantClient` (RLS) e filtra
 * `tenant_id`; a conversa e a rodada vêm da chamada gravada pelo motor, nunca do modelo.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { ACOES_DO_ORCAMENTO_DO_BOT } from '../orcamento/constants.js';

/**
 * @typedef {{
 *   orcamentoId: string, acao: string, numero: number, totalCentavos: number,
 *   mensagemId: string | null, chamadaId: string, criadoEm: Date,
 * }} OrcamentoDoBot
 */

/** @param {any} linha @returns {OrcamentoDoBot} */
const doBanco = (linha) => ({ ...linha, totalCentavos: Number(linha.totalCentavos) });

/**
 * Grava o vínculo do orçamento com a conversa da chamada. A mesma chamada de novo: nada muda.
 * Chamada de outra conversa ou de outro tenant: nada é gravado (`false`).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, chamadaId: string, orcamentoId: string, acao: string,
 *   numero: number, totalCentavos: number, mensagemId?: string | null }} vinculo
 * @returns {Promise<boolean>}  `true` se gravou agora
 */
export function vincularOrcamento(tenantId, vinculo) {
  const { conversaId, chamadaId, orcamentoId, acao, numero, totalCentavos } = vinculo;

  return getTenantClient(tenantId, async (tx) => {
    const inseridas = await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.orcamentos_do_bot (
          tenant_id,
          conversa_id,
          rodada_id,
          chamada_id,
          orcamento_id,
          acao,
          numero,
          total_centavos,
          mensagem_id
        )
      SELECT
        c.tenant_id,
        c.conversa_id,
        c.rodada_id,
        c.id,
        ${orcamentoId}::uuid,
        ${acao},
        ${numero}::integer,
        ${totalCentavos}::bigint,
        ${vinculo.mensagemId ?? null}::uuid
      FROM
        modulo_atendimento.ferramentas_chamadas c
      WHERE
        c.tenant_id = ${tenantId}::uuid
        AND c.id = ${chamadaId}::uuid
        AND c.conversa_id = ${conversaId}::uuid
      ON CONFLICT (tenant_id, chamada_id) DO NOTHING
    `;

    return inseridas > 0;
  });
}

/**
 * O vínculo de uma chamada (idempotência: a chamada já montou ou enviou), ou `null`.
 *
 * @param {string} tenantId
 * @param {string} chamadaId
 * @returns {Promise<OrcamentoDoBot | null>}
 */
export async function vinculoDaChamada(tenantId, chamadaId) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        o.orcamento_id::text AS "orcamentoId",
        o.acao,
        o.numero,
        o.total_centavos AS "totalCentavos",
        o.mensagem_id::text AS "mensagemId",
        o.chamada_id::text AS "chamadaId",
        o.created_at AS "criadoEm"
      FROM
        modulo_atendimento.orcamentos_do_bot o
      WHERE
        o.tenant_id = ${tenantId}::uuid
        AND o.chamada_id = ${chamadaId}::uuid
    `,
  );

  return linhas.length > 0 ? doBanco(linhas[0]) : null;
}

/**
 * O último orçamento que o bot MONTOU nesta conversa (para refazer o mesmo rascunho), ou `null`.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<string | null>}  o id do orçamento
 */
export async function ultimoMontadoNaConversa(tenantId, conversaId) {
  const linhas = /** @type {{ orcamentoId: string }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          o.orcamento_id::text AS "orcamentoId"
        FROM
          modulo_atendimento.orcamentos_do_bot o
        WHERE
          o.tenant_id = ${tenantId}::uuid
          AND o.conversa_id = ${conversaId}::uuid
          AND o.acao = ${ACOES_DO_ORCAMENTO_DO_BOT.MONTADO}
        ORDER BY
          o.created_at DESC,
          o.id DESC
        LIMIT
          1
      `,
    )
  );

  return linhas.length > 0 ? linhas[0].orcamentoId : null;
}

/**
 * Os vínculos da conversa, do mais recente ao mais antigo (para testes e auditoria).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, limite: number }} filtro
 * @returns {Promise<OrcamentoDoBot[]>}
 */
export async function listarOrcamentosDoBotNaConversa(tenantId, { conversaId, limite }) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        o.orcamento_id::text AS "orcamentoId",
        o.acao,
        o.numero,
        o.total_centavos AS "totalCentavos",
        o.mensagem_id::text AS "mensagemId",
        o.chamada_id::text AS "chamadaId",
        o.created_at AS "criadoEm"
      FROM
        modulo_atendimento.orcamentos_do_bot o
      WHERE
        o.tenant_id = ${tenantId}::uuid
        AND o.conversa_id = ${conversaId}::uuid
      ORDER BY
        o.created_at DESC,
        o.id DESC
      LIMIT
        ${limite}
    `,
  );

  return /** @type {any[]} */ (linhas).map(doBanco);
}
