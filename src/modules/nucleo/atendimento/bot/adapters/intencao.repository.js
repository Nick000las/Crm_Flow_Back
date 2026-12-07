/**
 * @file ADAPTER: a intenção do cliente na conversa (`conversas.intencao`, migration 0078).
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * Grava a intenção atual da conversa, por `getTenantClient` (RLS) e com `tenant_id` explícito.
 * Igual à que já está: não toca a linha.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, intencao: string }} pedido
 * @returns {Promise<boolean>} se mudou
 */
export function gravarIntencaoDaConversa(tenantId, { conversaId, intencao }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        intencao = ${intencao}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
        AND intencao IS DISTINCT FROM ${intencao}
    `;

    return alteradas > 0;
  });
}
