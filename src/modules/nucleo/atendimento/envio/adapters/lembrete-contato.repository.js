/**
 * @file ADAPTER: o contato e a conversa de saída do lembrete de tarefa (M6.3). Tudo dentro do
 * tenant (RLS) e filtrando `tenant_id`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import {
  DIRECOES_DA_MENSAGEM,
  ESTADOS_DO_CANAL,
  STATUS_DA_CONVERSA,
  STATUS_DE_ENTREGA,
} from '#modules/nucleo/atendimento/constants.js';

import { ESTADOS_DO_ENVIO } from '../constants.js';

/**
 * @param {string} tenantId
 * @returns {Promise<Set<string>>} os canais ativos do tenant
 */
export function listarCanaisAtivos(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text
        FROM
          modulo_atendimento.canais
        WHERE
          tenant_id = ${tenantId}::uuid
          AND estado = ${ESTADOS_DO_CANAL.ATIVO}
      `
    );

    return new Set(linhas.map(({ id }) => id));
  });
}

/**
 * A conversa não resolvida da pessoa no canal, ou, na falta dela, a do contato do número: abre o
 * contato (ligado à pessoa) e a conversa `aberta` quando não existem. O contato do canal que já é
 * de OUTRA pessoa nunca é reaproveitado (`conflito`): a mensagem iria para o número errado.
 *
 * @param {string} tenantId
 * @param {{ canalId: string, pessoaId: string, waId: string }} dados
 * @returns {Promise<{ conflito: true } | { conflito: false, conversaId: string, aberta: boolean }>}
 */
export function abrirConversaDeSaida(tenantId, { canalId, pessoaId, waId }) {
  return getTenantClient(tenantId, async (tx) => {
    // A mesma chave do CRM (sem o 55 e o nono dígito), para achar o número de qualquer jeito.
    const [{ chave: chaveTelefone }] = /** @type {{ chave: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          modulo_crm.chave_telefone (${`+${waId}`}) AS chave
      `
    );

    // Só vale a conversa cujo contato é o número do CRM: telefone trocado abre outra.
    const [daPessoa] = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          v.id::text
        FROM
          modulo_atendimento.conversas v
          JOIN modulo_atendimento.contatos_canal c ON c.tenant_id = v.tenant_id
          AND c.id = v.contato_id
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.canal_id = ${canalId}::uuid
          AND v.lead_id = ${pessoaId}::uuid
          AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA}
          AND (
            c.identificador_externo = ${waId}
            OR c.chave_telefone = ${chaveTelefone}
          )
        ORDER BY
          v.created_at DESC
        LIMIT
          1
      `
    );

    if (daPessoa) {
      return { conflito: false, conversaId: daPessoa.id, aberta: false };
    }

    const [achado] = /** @type {{ id: string, leadId: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text,
          lead_id::text AS "leadId"
        FROM
          modulo_atendimento.contatos_canal
        WHERE
          tenant_id = ${tenantId}::uuid
          AND canal_id = ${canalId}::uuid
          AND (
            identificador_externo = ${waId}
            OR chave_telefone = ${chaveTelefone}
          )
        ORDER BY
          (lead_id = ${pessoaId}::uuid) DESC NULLS LAST,
          (identificador_externo = ${waId}) DESC
        LIMIT
          1
      `
    );

    const [contato] = /** @type {{ id: string, leadId: string | null }[]} */ (
      achado
        ? [achado]
        : await tx.$queryRaw`
          INSERT INTO
            modulo_atendimento.contatos_canal AS c (tenant_id, canal_id, identificador_externo, chave_telefone, lead_id)
          VALUES
            (${tenantId}::uuid, ${canalId}::uuid, ${waId}, ${chaveTelefone}, ${pessoaId}::uuid)
          ON CONFLICT (tenant_id, canal_id, identificador_externo) DO UPDATE
          SET
            lead_id = COALESCE(c.lead_id, EXCLUDED.lead_id)
          RETURNING
            c.id::text,
            c.lead_id::text AS "leadId"
        `
    );

    if (contato.leadId && contato.leadId !== pessoaId) {
      return { conflito: true };
    }

    if (!contato.leadId) {
      // Outro job pode ter ligado o contato a outra pessoa entre a leitura e aqui.
      const ligados = /** @type {{ id: string }[]} */ (
        await tx.$queryRaw`
          UPDATE modulo_atendimento.contatos_canal
          SET
            lead_id = ${pessoaId}::uuid,
            chave_telefone = COALESCE(chave_telefone, ${chaveTelefone}),
            updated_at = CURRENT_TIMESTAMP
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ${contato.id}::uuid
            AND (
              lead_id IS NULL
              OR lead_id = ${pessoaId}::uuid
            )
          RETURNING
            id::text
        `
      );

      if (ligados.length === 0) {
        return { conflito: true };
      }
    }

    const [conversa] = /** @type {{ id: string, aberta: boolean }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.conversas AS v (tenant_id, canal_id, contato_id, lead_id, status)
        VALUES
          (${tenantId}::uuid, ${canalId}::uuid, ${contato.id}::uuid, ${pessoaId}::uuid, ${STATUS_DA_CONVERSA.ABERTA})
        ON CONFLICT (tenant_id, contato_id)
        WHERE
          status <> 'resolvida' DO UPDATE
        SET
          lead_id = COALESCE(v.lead_id, EXCLUDED.lead_id)
        RETURNING
          v.id::text,
          (xmax = 0) AS aberta
      `
    );

    return { conflito: false, conversaId: conversa.id, aberta: conversa.aberta };
  });
}

/**
 * O estado de cada mensagem de saída: `falhou` quando o envio falhou ou a Meta informou falha
 * depois; senão o estado do envio. Mensagem de outro tenant não aparece.
 *
 * @param {string} tenantId
 * @param {string[]} ids
 * @returns {Promise<{ id: string, estado: string }[]>}
 */
export function lerEstadoDasMensagens(tenantId, ids) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string, envioEstado: string, statusEntrega: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text,
          envio_estado AS "envioEstado",
          status_entrega AS "statusEntrega"
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ANY (${ids}::UUID[])
          AND direcao = ${DIRECOES_DA_MENSAGEM.SAIDA}
      `
    );

    return linhas.map(({ id, envioEstado, statusEntrega }) => ({
      id,
      estado:
        statusEntrega === STATUS_DE_ENTREGA.FALHOU ? ESTADOS_DO_ENVIO.FALHOU : envioEstado,
    }));
  });
}
