/**
 * @file Repositório de retenção e expiração de conversas e mídias do atendimento.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * ADAPTER: o que a retenção de conversas (S0-12) lê e apaga em
 * `modulo_atendimento`. Só ids e contagens: nenhum conteúdo de mensagem sobe
 * para o service.
 *
 * "Vencida" é a conversa cuja última mensagem (ou a criação, se nunca teve
 * mensagem) é anterior a `agora` menos o prazo em meses. A conta de meses é do
 * Postgres (`make_interval`), que respeita o tamanho de cada mês.
 */

/**
 * Prazo de retenção do tenant em meses (`tenants.retencao_conversa_meses`).
 * `null`: coluna vazia ou tenant inexistente (o service aplica o padrão).
 *
 * @param {string} tenantId
 * @returns {Promise<number | null>}
 */
export async function buscarPrazoDeRetencao(tenantId) {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { retencaoConversaMeses: true },
  });

  return tenant?.retencaoConversaMeses ?? null;
}

/**
 * Até `limite` conversas vencidas, as mais antigas primeiro.
 *
 * @param {string} tenantId
 * @param {{ agora: Date, meses: number, limite: number }} filtro
 * @returns {Promise<{ id: string, contatoId: string }[]>}
 */
export function listarConversasVencidas(tenantId, { agora, meses, limite }) {
  const instante = agora.toISOString();

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text AS id,
        contato_id::text AS "contatoId"
      FROM
        modulo_atendimento.conversas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND COALESCE(ultima_mensagem_em, created_at) < (${instante}::timestamptz - make_interval(months => ${meses}::int)) AT TIME ZONE 'UTC'
      ORDER BY
        COALESCE(ultima_mensagem_em, created_at),
        id
      LIMIT
        ${limite}::int
    `,
  );
}

/**
 * Arquivos (mídia) das mensagens das conversas.
 *
 * @param {string} tenantId
 * @param {string[]} conversaIds
 * @returns {Promise<string[]>}
 */
export function listarArquivosDasConversas(tenantId, conversaIds) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT DISTINCT
        arquivo_id::text AS id
      FROM
        modulo_atendimento.mensagens
      WHERE
        tenant_id = ${tenantId}::uuid
        AND conversa_id = ANY (${conversaIds}::UUID[])
        AND arquivo_id IS NOT NULL
    `;

    return /** @type {{ id: string }[]} */ (linhas).map((linha) => linha.id);
  });
}

/**
 * Exclui as conversas (as mensagens saem em cascata; o uso de IA fica, com
 * `conversa_id` nulo). Confere o vencimento de novo: conversa que recebeu
 * mensagem desde a listagem fica.
 *
 * @param {string} tenantId
 * @param {string[]} conversaIds
 * @param {{ agora: Date, meses: number }} filtro
 * @returns {Promise<{ conversas: number, mensagens: number }>}
 */
export function excluirConversas(tenantId, conversaIds, { agora, meses }) {
  const instante = agora.toISOString();

  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH
        apagadas AS (
          DELETE FROM modulo_atendimento.conversas
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ANY (${conversaIds}::UUID[])
            AND COALESCE(ultima_mensagem_em, created_at) < (${instante}::timestamptz - make_interval(months => ${meses}::int)) AT TIME ZONE 'UTC'
          RETURNING
            id
        )
      SELECT
        (
          SELECT
            count(*)
          FROM
            apagadas
        )::int AS conversas,
        (
          SELECT
            count(*)
          FROM
            modulo_atendimento.mensagens
          WHERE
            tenant_id = ${tenantId}::uuid
            AND conversa_id IN (
              SELECT
                id
              FROM
                apagadas
            )
        )::int AS mensagens
    `;

    return /** @type {{ conversas: number, mensagens: number }[]} */ (linhas)[0];
  });
}

/**
 * Exclui, entre os contatos informados, os que não têm mais nenhuma conversa.
 *
 * @param {string} tenantId
 * @param {string[]} contatoIds
 * @returns {Promise<number>} contatos excluídos
 */
export function excluirContatosSemConversa(tenantId, contatoIds) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH
        apagados AS (
          DELETE FROM modulo_atendimento.contatos_canal c
          WHERE
            c.tenant_id = ${tenantId}::uuid
            AND c.id = ANY (${contatoIds}::UUID[])
            AND NOT EXISTS (
              SELECT
                1
              FROM
                modulo_atendimento.conversas v
              WHERE
                v.tenant_id = c.tenant_id
                AND v.contato_id = c.id
            )
          RETURNING
            c.id
        )
      SELECT
        count(*)::int AS total
      FROM
        apagados
    `;

    return /** @type {{ total: number }[]} */ (linhas)[0].total;
  });
}
