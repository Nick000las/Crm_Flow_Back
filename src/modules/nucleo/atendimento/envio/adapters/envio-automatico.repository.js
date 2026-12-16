/**
 * @file ADAPTER: a conversa por onde sai uma mensagem automática (S2-F01): a mais recente da
 * pessoa no canal do template, com o canal WhatsApp ativo. Só lê.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @param {string} tenantId
 * @param {{ pessoaId: string, canalId: string }} consulta
 * @returns {Promise<{ id: string, janelaExpiraEm: Date | null } | null>}
 */
export async function buscarConversaDaPessoaNoCanal(tenantId, { pessoaId, canalId }) {
  const linhas = /** @type {{ id: string, janelaExpiraEm: Date | null }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          v.id::TEXT,
          v.janela_24h_expira_em AS "janelaExpiraEm"
        FROM
          modulo_atendimento.conversas v
          JOIN modulo_atendimento.canais k ON k.tenant_id = v.tenant_id
          AND k.id = v.canal_id
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.lead_id = ${pessoaId}::uuid
          AND v.canal_id = ${canalId}::uuid
          AND k.tipo = 'whatsapp'
          AND k.estado = 'ativo'
        ORDER BY
          v.ultima_mensagem_em DESC NULLS LAST,
          v.id
        LIMIT
          1
      `,
    )
  );

  return linhas[0] ?? null;
}
