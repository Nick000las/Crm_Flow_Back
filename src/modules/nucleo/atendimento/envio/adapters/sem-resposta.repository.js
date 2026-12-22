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

/**
 * A última mensagem do cliente de cada pessoa (quem nunca escreveu fica de fora).
 *
 * @param {string} tenantId
 * @param {string[]} pessoaIds
 * @returns {Promise<{ pessoaId: string, em: Date }[]>}
 */
export function buscarUltimasEntradas(tenantId, pessoaIds) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        v.lead_id::TEXT AS "pessoaId",
        max(m.created_at) AT TIME ZONE 'UTC' AS em
      FROM
        modulo_atendimento.conversas v
        JOIN modulo_atendimento.mensagens m ON m.tenant_id = v.tenant_id
        AND m.conversa_id = v.id
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.lead_id = ANY (${pessoaIds}::UUID[])
        AND m.direcao = 'entrada'
      GROUP BY
        v.lead_id
    `,
  );
}

/**
 * Pessoas que já escreveram pelo WhatsApp e cuja última mensagem (de qualquer lado, em qualquer
 * conversa) é de `ate` ou antes; a mais recente primeiro. `apos` é o último item da página
 * anterior (o instante vai como texto para não perder os microssegundos).
 *
 * @param {string} tenantId
 * @param {{ ate: Date, apos: { pessoaId: string, ultimaMensagemEm: string } | null, limite: number }} consulta
 * @returns {Promise<{ pessoaId: string, conversaId: string, ultimaMensagemId: string,
 *   ultimaMensagemEm: string }[]>}
 */
export function listarPessoasEmSilencio(tenantId, { ate, apos, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      WITH
        ultimas AS (
          SELECT DISTINCT
            ON (v.lead_id) v.lead_id,
            v.id AS conversa_id,
            m.id AS mensagem_id,
            m.created_at
          FROM
            modulo_atendimento.conversas v
            JOIN modulo_atendimento.canais k ON k.tenant_id = v.tenant_id
            AND k.id = v.canal_id
            JOIN modulo_atendimento.mensagens m ON m.tenant_id = v.tenant_id
            AND m.conversa_id = v.id
          WHERE
            v.tenant_id = ${tenantId}::uuid
            AND v.lead_id IS NOT NULL
            AND k.tipo = 'whatsapp'
          ORDER BY
            v.lead_id,
            m.created_at DESC,
            m.id DESC
        )
      SELECT
        u.lead_id::TEXT AS "pessoaId",
        u.conversa_id::TEXT AS "conversaId",
        u.mensagem_id::TEXT AS "ultimaMensagemId",
        u.created_at::TEXT AS "ultimaMensagemEm"
      FROM
        ultimas u
      WHERE
        u.created_at AT TIME ZONE 'UTC' <= ${ate}::timestamptz
        AND (
          ${apos?.pessoaId ?? null}::uuid IS NULL
          OR (u.created_at, u.lead_id) < (${apos?.ultimaMensagemEm ?? null}::timestamp, ${apos?.pessoaId ?? null}::uuid)
        )
        AND EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.conversas c
            JOIN modulo_atendimento.mensagens e ON e.tenant_id = c.tenant_id
            AND e.conversa_id = c.id
          WHERE
            c.tenant_id = ${tenantId}::uuid
            AND c.lead_id = u.lead_id
            AND e.direcao = 'entrada'
        )
      ORDER BY
        u.created_at DESC,
        u.lead_id DESC
      LIMIT
        ${limite}::INT
    `,
  );
}
