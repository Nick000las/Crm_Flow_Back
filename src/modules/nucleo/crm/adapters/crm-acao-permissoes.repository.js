/**
 * @file ADAPTER: `crm_acao_permissao` (C2; tabela da 0052). O que o dono liberou (ou desligou) por ação para um papel — hoje só o BOT. Sem lin…
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * ADAPTER: `crm_acao_permissao` (C2; tabela da 0052). O que o dono liberou
 * (ou desligou) por ação para um papel — hoje só o BOT. Sem linha = negado.
 *
 * @typedef {{ acao: string, permitido: boolean }} PermissaoDeAcao
 */

/**
 * @param {string} tenantId
 * @param {string} papel
 * @returns {Promise<PermissaoDeAcao[]>}
 */
export function listarPermissoesDeAcao(tenantId, papel) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        acao,
        permitido
      FROM
        modulo_crm.crm_acao_permissao
      WHERE
        tenant_id = ${tenantId}::uuid
        AND papel = ${papel}
      ORDER BY
        acao
    `,
  );
}

/**
 * Grava cada ação informada (as outras ficam como estão), numa transação.
 *
 * @param {string} tenantId
 * @param {string} papel
 * @param {Record<string, boolean>} acoes
 */
export function salvarPermissoesDeAcao(tenantId, papel, acoes) {
  const entradas = Object.entries(acoes);

  if (entradas.length === 0) {
    return Promise.resolve();
  }

  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_crm.crm_acao_permissao (tenant_id, papel, acao, permitido)
      SELECT
        ${tenantId}::uuid,
        ${papel},
        a.acao,
        a.permitido
      FROM
        unnest(${entradas.map(([acao]) => acao)}::VARCHAR[], ${entradas.map(([, permitido]) => permitido)}::BOOLEAN[]) AS a (acao, permitido)
      ON CONFLICT (tenant_id, papel, acao) DO UPDATE
      SET
        permitido = EXCLUDED.permitido,
        updated_at = CURRENT_TIMESTAMP
    `,
  );
}
