/**
 * @file Leituras do tempo real da conversa (C12): o responsável da conversa na hora do aviso e o
 * papel de quem conecta no socket. Só lê, pela RLS do tenant; não grava nada.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * O responsável atual da conversa (`usuario_atribuido_id`), ou `null` se a
 * conversa não existe no tenant.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<{ responsavelId: string | null } | null>}
 */
export function buscarResponsavelDaConversa(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        usuario_atribuido_id::text AS responsavel_id
      FROM
        modulo_atendimento.conversas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
    `;

    if (linhas.length === 0) {
      return null;
    }

    return { responsavelId: linhas[0].responsavel_id ?? null };
  });
}

/**
 * O papel atual de quem conecta, se o usuário existe e está ativo no tenant.
 *
 * @param {{ tenantId: string, userId: string }} identidade
 * @returns {Promise<{ role: string } | undefined>}
 */
export function buscarUsuarioDaConexao({ tenantId, userId }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        role
      FROM
        public.usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${userId}::uuid
        AND ativo = TRUE
    `;

    return linhas[0];
  });
}
