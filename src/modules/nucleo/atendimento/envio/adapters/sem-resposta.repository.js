/**
 * @file ADAPTER: o silêncio do cliente (S2-F03, C15 v2): as conversas do WhatsApp em que a nossa
 * mensagem foi a última e ficou sem resposta, e a última mensagem de uma conversa. Só lê.
 * Os instantes de `mensagens.created_at` (TIMESTAMP sem fuso, gravados em UTC) saem como
 * `timestamptz` e entram comparados em UTC.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {object} ConversaSemResposta
 * @property {string} conversaId
 * @property {string} pessoaId
 * @property {string} ultimaMensagemId
 * @property {Date} ultimaMensagemEm
 * @property {Date} ultimaEntradaEm  a última mensagem do cliente (o silêncio começa aí)
 */

/**
 * Conversas abertas de WhatsApp ativo, de uma pessoa do CRM, que já receberam mensagem do cliente
 * alguma vez e cuja ÚLTIMA mensagem é nossa (saída, que não falhou) e caiu em [`desde`, `ate`].
 *
 * @param {string} tenantId
 * @param {{ desde: Date, ate: Date, limite: number }} consulta
 * @returns {Promise<ConversaSemResposta[]>}
 */
export function listarConversasSemResposta(tenantId, { desde, ate, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        v.id::TEXT AS "conversaId",
        v.lead_id::TEXT AS "pessoaId",
        u.id::TEXT AS "ultimaMensagemId",
        u.criada_em AS "ultimaMensagemEm",
        e.criada_em AS "ultimaEntradaEm"
      FROM
        modulo_atendimento.conversas v
        JOIN modulo_atendimento.canais k ON k.tenant_id = v.tenant_id
        AND k.id = v.canal_id
        JOIN LATERAL (
          SELECT
            m.id,
            m.direcao,
            m.status_entrega,
            m.created_at AT TIME ZONE 'UTC' AS criada_em
          FROM
            modulo_atendimento.mensagens m
          WHERE
            m.tenant_id = v.tenant_id
            AND m.conversa_id = v.id
          ORDER BY
            m.created_at DESC,
            m.id DESC
          LIMIT
            1
        ) u ON TRUE
        JOIN LATERAL (
          SELECT
            max(m.created_at) AT TIME ZONE 'UTC' AS criada_em
          FROM
            modulo_atendimento.mensagens m
          WHERE
            m.tenant_id = v.tenant_id
            AND m.conversa_id = v.id
            AND m.direcao = 'entrada'
        ) e ON e.criada_em IS NOT NULL
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.lead_id IS NOT NULL
        AND v.status = 'aberta'
        AND k.tipo = 'whatsapp'
        AND k.estado = 'ativo'
        AND u.direcao = 'saida'
        AND u.status_entrega <> 'falhou'
        AND u.criada_em >= ${desde}::timestamptz
        AND u.criada_em <= ${ate}::timestamptz
      ORDER BY
        u.criada_em,
        v.id
      LIMIT
        ${limite}::INT
    `,
  );
}

/**
 * A última mensagem da conversa (id e direção), ou `null` se a conversa não é do tenant.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<{ id: string, direcao: string } | null>}
 */
export async function buscarUltimaMensagem(tenantId, conversaId) {
  const linhas = /** @type {{ id: string, direcao: string }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          m.id::TEXT,
          m.direcao
        FROM
          modulo_atendimento.mensagens m
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND m.conversa_id = ${conversaId}::uuid
        ORDER BY
          m.created_at DESC,
          m.id DESC
        LIMIT
          1
      `,
    )
  );

  return linhas[0] ?? null;
}
