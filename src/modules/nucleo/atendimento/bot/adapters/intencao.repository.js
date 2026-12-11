/**
 * @file ADAPTER: a intenção do cliente na conversa (`conversas.intencao`, migration 0078).
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { eventoIntencaoDefinida } from '#modules/nucleo/atendimento/eventos/payloads.js';

/**
 * Grava a intenção atual da conversa, por `getTenantClient` (RLS) e com `tenant_id` explícito.
 * Igual à que já está: não toca a linha. Mudou: `conversa.intencao_definida` do C1 (S2-E01) na
 * mesma transação.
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

    if (alteradas === 0) {
      return false;
    }

    await publicarEventos(tx, tenantId, [eventoIntencaoDefinida({ conversaId, intencao })]);

    return true;
  });
}
