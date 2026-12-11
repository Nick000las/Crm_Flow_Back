/**
 * @file Repositório da origem da conversa (S2-E05): o que a primeira mensagem trouxe de link ou anúncio.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * Guarda a origem na conversa, só se ela ainda não tem: a primeira vale, a mensagem seguinte (ou o
 * job repetido) não sobrescreve. Pela RLS do tenant.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {import('../origem/origem-da-entrada.js').OrigemDaEntrada} origem
 */
export function gravarOrigemDaConversa(tenantId, conversaId, origem) {
  const json = JSON.stringify(origem);

  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        origem = ${json}::jsonb
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
        AND origem IS NULL
    `,
  );
}
