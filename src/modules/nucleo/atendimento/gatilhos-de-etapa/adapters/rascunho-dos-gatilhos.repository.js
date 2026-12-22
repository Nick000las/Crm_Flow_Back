/**
 * @file ADAPTER: o rascunho dos gatilhos de etapa (`gatilhos_rascunhos`, migration 0215, S3-E04):
 * um por tenant. As gravações rodam com a trava do tenant, onde o service confere a revisão.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Transacao
 * @typedef {{ etapas: object[], versaoBase: number, revisao: number, atualizadoEm: Date }}
 *   LinhaDoRascunhoDosGatilhos
 */

/**
 * Trava o rascunho do tenant até o fim da transação: salvar e publicar passam um de cada vez.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 */
export async function travarRascunhoDosGatilhos(tx, tenantId) {
  await tx.$queryRaw`
    SELECT
      pg_advisory_xact_lock(hashtextextended (${`gatilhos_rascunho:${tenantId}`}, 0))::TEXT AS travada
  `;
}

/**
 * @template T
 * @param {string} tenantId
 * @param {(tx: Transacao) => Promise<T>} casoDeUso
 * @returns {Promise<T>}
 */
export function comTransacaoDoRascunhoDosGatilhos(tenantId, casoDeUso) {
  return getTenantClient(tenantId, async (tx) => {
    await travarRascunhoDosGatilhos(tx, tenantId);

    return casoDeUso(tx);
  });
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<LinhaDoRascunhoDosGatilhos | null>}
 */
export async function buscarRascunhoDosGatilhosNaTransacao(tx, tenantId) {
  const linhas = /** @type {LinhaDoRascunhoDosGatilhos[]} */ (
    await tx.$queryRaw`
      SELECT
        etapas,
        versao_base AS "versaoBase",
        revisao,
        updated_at AS "atualizadoEm"
      FROM
        modulo_atendimento.gatilhos_rascunhos
      WHERE
        tenant_id = ${tenantId}::UUID
    `
  );

  return linhas[0] ?? null;
}

/** @param {string} tenantId */
export function buscarRascunhoDosGatilhos(tenantId) {
  return getTenantClient(tenantId, (tx) => buscarRascunhoDosGatilhosNaTransacao(tx, tenantId));
}

/**
 * Cria o rascunho (revisão 1) ou troca a lista e sobe a revisão; `versao_base` só na criação.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {{ etapas: object[], versaoBase: number, usuarioId: string | null }} dados
 */
export function gravarRascunhoDosGatilhos(tx, tenantId, dados) {
  return tx.$executeRaw`
    INSERT INTO
      modulo_atendimento.gatilhos_rascunhos (tenant_id, etapas, versao_base, atualizado_por)
    VALUES
      (${tenantId}::UUID, ${JSON.stringify(dados.etapas)}::JSONB, ${dados.versaoBase}, ${dados.usuarioId}::UUID)
    ON CONFLICT (tenant_id) DO UPDATE
    SET
      etapas = EXCLUDED.etapas,
      atualizado_por = EXCLUDED.atualizado_por,
      revisao = gatilhos_rascunhos.revisao + 1
  `;
}

/**
 * Apaga o rascunho; com `revisao`, só se ele ainda for aquele (o publicar não leva junto uma
 * gravação mais nova). Devolve quantos apagou.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {number | null} [revisao]
 * @returns {Promise<number>}
 */
export function apagarRascunhoDosGatilhosNaTransacao(tx, tenantId, revisao = null) {
  return tx.$executeRaw`
    DELETE FROM modulo_atendimento.gatilhos_rascunhos
    WHERE
      tenant_id = ${tenantId}::UUID
      AND (
        ${revisao}::INT IS NULL
        OR revisao = ${revisao}::INT
      )
  `;
}

/** @param {string} tenantId */
export function apagarRascunhoDosGatilhos(tenantId) {
  return getTenantClient(tenantId, (tx) => apagarRascunhoDosGatilhosNaTransacao(tx, tenantId));
}
