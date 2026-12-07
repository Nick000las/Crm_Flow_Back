/**
 * @file ADAPTER: quem responde pela conversa, para a notificação de vendas do bot (S1-C04,
 * S1-C10). Só leitura.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * O usuário atribuído à conversa, se existe e está ativo; senão `null`.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<string | null>}
 */
export function lerResponsavelDaConversa(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ usuarioId: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          u.id::text AS "usuarioId"
        FROM
          modulo_atendimento.conversas c
          JOIN usuarios u ON u.tenant_id = c.tenant_id
          AND u.id = c.usuario_atribuido_id
        WHERE
          c.tenant_id = ${tenantId}::uuid
          AND c.id = ${conversaId}::uuid
          AND u.ativo = TRUE
      `
    );

    return linhas[0]?.usuarioId ?? null;
  });
}
