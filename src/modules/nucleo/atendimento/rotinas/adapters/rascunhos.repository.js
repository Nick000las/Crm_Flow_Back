/**
 * @file ADAPTER: o rascunho da rotina (`rotinas_rascunhos`, migration 0215, S3-E04): no máximo um
 * por rotina. As gravações rodam na transação com a trava das rotinas do tenant
 * (`comTransacaoDasRotinas`), onde o service confere a revisão.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Transacao
 * @typedef {{
 *   conteudo: import('./rotinas.repository.js').ConteudoDaRotina, grafo: object | null,
 *   versaoBase: number, revisao: number, atualizadoEm: Date, atualizadoPorId: string | null,
 *   atualizadoPorNome: string | null,
 * }} LinhaDoRascunho
 */

/**
 * O rascunho da rotina dentro da transação, ou `null`.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} rotinaId
 * @returns {Promise<LinhaDoRascunho | null>}
 */
export async function buscarRascunhoNaTransacao(tx, tenantId, rotinaId) {
  const linhas = /** @type {LinhaDoRascunho[]} */ (
    await tx.$queryRaw`
      SELECT
        r.conteudo,
        r.grafo,
        r.versao_base AS "versaoBase",
        r.revisao,
        r.updated_at AS "atualizadoEm",
        r.atualizado_por::TEXT AS "atualizadoPorId",
        u.nome AS "atualizadoPorNome"
      FROM
        modulo_atendimento.rotinas_rascunhos r
        LEFT JOIN public.usuarios u ON u.tenant_id = r.tenant_id
        AND u.id = r.atualizado_por
      WHERE
        r.tenant_id = ${tenantId}::UUID
        AND r.rotina_id = ${rotinaId}::UUID
    `
  );

  return linhas[0] ?? null;
}

/**
 * @param {string} tenantId
 * @param {string} rotinaId
 */
export function buscarRascunho(tenantId, rotinaId) {
  return getTenantClient(tenantId, (tx) => buscarRascunhoNaTransacao(tx, tenantId, rotinaId));
}

/**
 * Cria o rascunho (revisão 1) ou troca o conteúdo e sobe a revisão. A versão de onde ele partiu
 * (`versao_base`) só é escrita na criação.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} rotinaId
 * @param {{ conteudo: object, grafo: object | null, versaoBase: number,
 *   usuarioId: string | null }} dados
 */
export function gravarRascunho(tx, tenantId, rotinaId, dados) {
  return tx.$executeRaw`
    INSERT INTO
      modulo_atendimento.rotinas_rascunhos (tenant_id, rotina_id, conteudo, grafo, versao_base, atualizado_por)
    VALUES
      (
        ${tenantId}::UUID,
        ${rotinaId}::UUID,
        ${JSON.stringify(dados.conteudo)}::JSONB,
        ${dados.grafo ? JSON.stringify(dados.grafo) : null}::JSONB,
        ${dados.versaoBase},
        ${dados.usuarioId}::UUID
      )
    ON CONFLICT (tenant_id, rotina_id) DO UPDATE
    SET
      conteudo = EXCLUDED.conteudo,
      grafo = EXCLUDED.grafo,
      atualizado_por = EXCLUDED.atualizado_por,
      revisao = rotinas_rascunhos.revisao + 1
  `;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} rotinaId
 */
export function apagarRascunho(tx, tenantId, rotinaId) {
  return tx.$executeRaw`
    DELETE FROM modulo_atendimento.rotinas_rascunhos
    WHERE
      tenant_id = ${tenantId}::UUID
      AND rotina_id = ${rotinaId}::UUID
  `;
}
