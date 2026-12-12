/**
 * @file ADAPTER: a pontuação do lead pela conversa (S2-E06, `lead_pontuacao_conversa`, migration
 * 0176). Guarda e lê; não decide nada. Toda leitura e escrita passa por `getTenantClient` (RLS) e
 * com `tenant_id` explícito. Nenhum texto da conversa chega aqui: só a nota, o retrato de sinais
 * (booleanos e números), a explicação e o histórico de valores.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {{ sinal: string, rotulo: string, pontos: number }} LinhaDaExplicacao
 * @typedef {{
 *   leadId: string, score: number, sinais: Record<string, unknown>,
 *   explicacao: LinhaDaExplicacao[], historico: { score: number, em: string }[],
 *   calculadoEm: Date,
 * }} PontuacaoGuardada
 */

/**
 * Grava a nota da pessoa (cria ou troca). Idempotente: nota, retrato e explicação iguais aos já
 * guardados não tocam a linha. Nota diferente soma ao histórico (só os últimos `limiteDoHistorico`).
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {{ score: number, sinais: object, explicacao: object[] }} pontuacao
 * @param {number} limiteDoHistorico
 * @returns {Promise<boolean>} se gravou (criou ou mudou)
 */
export function gravarPontuacaoDoLead(tenantId, leadId, pontuacao, limiteDoHistorico) {
  const sinais = JSON.stringify(pontuacao.sinais);
  const explicacao = JSON.stringify(pontuacao.explicacao);
  const inicio = JSON.stringify([{ score: pontuacao.score, em: new Date().toISOString() }]);

  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      INSERT INTO
        modulo_crm.lead_pontuacao_conversa AS t (tenant_id, lead_id, score, sinais, explicacao, historico, calculado_em)
      VALUES
        (
          ${tenantId}::uuid,
          ${leadId}::uuid,
          ${pontuacao.score}::smallint,
          ${sinais}::jsonb,
          ${explicacao}::jsonb,
          ${inicio}::jsonb,
          now()
        )
      ON CONFLICT (tenant_id, lead_id) DO UPDATE
      SET
        score = EXCLUDED.score,
        sinais = EXCLUDED.sinais,
        explicacao = EXCLUDED.explicacao,
        calculado_em = now(),
        historico = CASE
          WHEN t.score IS DISTINCT FROM EXCLUDED.score THEN (
            SELECT
              COALESCE(
                jsonb_agg(
                  e.item
                  ORDER BY
                    e.ordem
                ),
                '[]'::jsonb
              )
            FROM
              (
                SELECT
                  a.item,
                  a.ordem
                FROM
                  jsonb_array_elements(t.historico || EXCLUDED.historico) WITH ORDINALITY AS a (item, ordem)
                ORDER BY
                  a.ordem DESC
                LIMIT
                  ${limiteDoHistorico}
              ) e
          )
          ELSE t.historico
        END
      WHERE
        t.score IS DISTINCT FROM EXCLUDED.score
        OR t.sinais IS DISTINCT FROM EXCLUDED.sinais
        OR t.explicacao IS DISTINCT FROM EXCLUDED.explicacao
    `;

    return alteradas > 0;
  });
}

/**
 * @param {string} tenantId
 * @param {string} leadId
 * @returns {Promise<PontuacaoGuardada | null>}
 */
export async function lerPontuacaoDoLead(tenantId, leadId) {
  const linhas = await lerPontuacoesDosLeads(tenantId, [leadId]);

  return linhas[0] ?? null;
}

/**
 * @param {string} tenantId
 * @param {string[]} leadIds
 * @returns {Promise<PontuacaoGuardada[]>}
 */
export function lerPontuacoesDosLeads(tenantId, leadIds) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        lead_id::text AS "leadId",
        score::int AS score,
        sinais,
        explicacao,
        historico,
        calculado_em AS "calculadoEm"
      FROM
        modulo_crm.lead_pontuacao_conversa
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id = ANY (${leadIds}::UUID[])
    `,
  );
}

/**
 * A pessoa de uma oportunidade (fora da lixeira não importa aqui: quem chama confere a
 * visibilidade da pessoa).
 *
 * @param {string} tenantId
 * @param {string} oportunidadeId
 * @returns {Promise<string | null>}
 */
export async function buscarPessoaDaOportunidade(tenantId, oportunidadeId) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        lead_id::text AS "leadId"
      FROM
        modulo_crm.crm_deal
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${oportunidadeId}::uuid
    `,
  );

  return linhas[0]?.leadId ?? null;
}

/**
 * Uma página do retrato de sinais de quem já tem nota (por id da pessoa, estável), para recalcular
 * sem reler a conversa. Pessoa anonimizada ou na lixeira não entra.
 *
 * @param {string} tenantId
 * @param {{ depoisDe?: string | null, limite: number }} pagina
 * @returns {Promise<{ leadId: string, score: number, sinais: Record<string, unknown> }[]>}
 */
export function listarSinaisParaRecalculo(tenantId, { depoisDe = null, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        p.lead_id::text AS "leadId",
        p.score::int AS score,
        p.sinais
      FROM
        modulo_crm.lead_pontuacao_conversa p
        JOIN modulo_crm.leads l ON l.tenant_id = p.tenant_id
        AND l.id = p.lead_id
      WHERE
        p.tenant_id = ${tenantId}::uuid
        AND l.anonimizado_em IS NULL
        AND l.deleted_at IS NULL
        AND (
          ${depoisDe}::uuid IS NULL
          OR p.lead_id > ${depoisDe}::uuid
        )
      ORDER BY
        p.lead_id
      LIMIT
        ${limite}
    `,
  );
}

/**
 * Apaga a nota da pessoa (anonimização fora do fluxo do CRM, recurso desligado).
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @returns {Promise<number>}
 */
export function apagarPontuacaoDoLead(tenantId, leadId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      DELETE FROM modulo_crm.lead_pontuacao_conversa
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id = ${leadId}::uuid
    `,
  );
}

/**
 * Dentro da transação da anonimização (C4): a nota é dado pessoal derivado e some com a pessoa.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string[]} leadIds
 * @returns {Promise<number>}
 */
export function apagarPontuacoesDasPessoas(tx, tenantId, leadIds) {
  return tx.$executeRaw`
    DELETE FROM modulo_crm.lead_pontuacao_conversa
    WHERE
      tenant_id = ${tenantId}::uuid
      AND lead_id = ANY (${leadIds}::UUID[])
  `;
}
