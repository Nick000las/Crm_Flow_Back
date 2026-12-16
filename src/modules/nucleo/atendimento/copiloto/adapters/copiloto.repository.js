/**
 * @file Leitura da conversa para o copiloto do atendente (S2-G01, S2-G02): só quem é o
 * responsável e qual pessoa do CRM está ligada. Não grava nada.
 * @layer adapter
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<{ responsavelId: string | null, leadId: string | null } | null>}  `null`:
 *   a conversa não existe neste tenant
 */
export function lerConversaDoCopiloto(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ responsavelId: string | null, leadId: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          usuario_atribuido_id::text AS "responsavelId",
          lead_id::text AS "leadId"
        FROM
          modulo_atendimento.conversas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${conversaId}::uuid
      `
    );

    return linhas[0]
      ? { responsavelId: linhas[0].responsavelId ?? null, leadId: linhas[0].leadId ?? null }
      : null;
  });
}
