/**
 * @file ADAPTER: marca do resumo da conversa (`conversas.resumo_ate`, migration 0104), o trecho a
 * resumir e as conversas de fim de ciclo (S1-B10).
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * REPOSITORY: a marca é o instante da última mensagem coberta pelo último resumo. Os instantes
 * circulam como texto (`YYYY-MM-DDTHH:MI:SS.US`, sem fuso, como as colunas) para não perder os
 * microssegundos do banco no `Date` do JS: a mesma marca volta exata ao soltar.
 *
 * @typedef {{ pessoaId: string, de: string | null, ate: string }} TrechoReservado
 */

const FORMATO_DA_MARCA = 'YYYY-MM-DD"T"HH24:MI:SS.US';

/**
 * Reserva o trecho novo da conversa: avança `resumo_ate` até a última mensagem, só se a marca
 * ainda é a lida (outra execução que avançou antes ganha) e se há mensagem depois dela. Conversa
 * sem pessoa ligada não é reservada.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<TrechoReservado | null>}
 */
export function reservarTrecho(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {TrechoReservado[]} */ (
      await tx.$queryRaw`
        WITH
          alvo AS (
            SELECT
              v.id,
              v.resumo_ate AS de,
              (
                SELECT
                  max(m.created_at)
                FROM
                  modulo_atendimento.mensagens m
                WHERE
                  m.tenant_id = v.tenant_id
                  AND m.conversa_id = v.id
              ) AS ate
            FROM
              modulo_atendimento.conversas v
            WHERE
              v.tenant_id = ${tenantId}::uuid
              AND v.id = ${conversaId}::uuid
              AND v.lead_id IS NOT NULL
          )
        UPDATE modulo_atendimento.conversas v
        SET
          resumo_ate = alvo.ate
        FROM
          alvo
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id = alvo.id
          AND alvo.ate IS NOT NULL
          AND (
            alvo.de IS NULL
            OR alvo.ate > alvo.de
          )
          AND v.resumo_ate IS NOT DISTINCT FROM alvo.de
        RETURNING
          v.lead_id::text AS "pessoaId",
          to_char(alvo.de, ${FORMATO_DA_MARCA}) AS de,
          to_char(alvo.ate, ${FORMATO_DA_MARCA}) AS ate
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Devolve a marca ao valor de antes, só se ninguém a avançou depois (falha inesperada ao gravar
 * no CRM: o próximo ciclo tenta de novo).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {{ de: string | null, ate: string }} trecho
 */
export function soltarTrecho(tenantId, conversaId, { de, ate }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        resumo_ate = ${de}::timestamp
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
        AND resumo_ate = ${ate}::timestamp
    `,
  );
}

/**
 * As últimas `quantas` mensagens do trecho (`de`, `ate`], da mais antiga para a mais nova.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {{ de: string | null, ate: string, quantas: number }} trecho
 * @returns {Promise<import('../resumo.js').MensagemDoTrecho[]>}
 */
export function lerMensagensDoTrecho(tenantId, conversaId, { de, ate, quantas }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {import('../resumo.js').MensagemDoTrecho[]} */ (
      await tx.$queryRaw`
        SELECT
          m.direcao,
          m.conteudo,
          m.transcricao
        FROM
          modulo_atendimento.mensagens m
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND m.conversa_id = ${conversaId}::uuid
          AND m.created_at <= ${ate}::timestamp
          AND (
            ${de}::timestamp IS NULL
            OR m.created_at > ${de}::timestamp
          )
        ORDER BY
          m.created_at DESC,
          m.id DESC
        LIMIT
          ${quantas}::int
      `
    );

    return [...linhas].reverse();
  });
}

/**
 * Conversas de fim de ciclo com pessoa ligada: resolvidas ou com a janela de 24 h vencida, com
 * mensagem nas últimas `janelaHoras` e alguma mensagem depois do último resumo.
 *
 * @param {string} tenantId
 * @param {{ agora: Date, janelaHoras: number, limite: number }} filtro
 * @returns {Promise<{ conversaId: string }[]>}
 */
export function listarConversasDeFimDeCiclo(tenantId, { agora, janelaHoras, limite }) {
  const instante = agora.toISOString();

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        v.id::text AS "conversaId"
      FROM
        modulo_atendimento.conversas v
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.lead_id IS NOT NULL
        AND (
          v.status = 'resolvida'
          OR v.janela_24h_expira_em <= (${instante}::timestamptz AT TIME ZONE 'UTC')
        )
        AND v.ultima_mensagem_em >= (${instante}::timestamptz - make_interval(hours => ${janelaHoras}::int)) AT TIME ZONE 'UTC'
        AND EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.mensagens m
          WHERE
            m.tenant_id = v.tenant_id
            AND m.conversa_id = v.id
            AND (
              v.resumo_ate IS NULL
              OR m.created_at > v.resumo_ate
            )
        )
      ORDER BY
        v.ultima_mensagem_em,
        v.id
      LIMIT
        ${limite}::int
    `,
  );
}
