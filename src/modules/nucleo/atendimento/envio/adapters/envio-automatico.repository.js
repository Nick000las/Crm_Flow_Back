/**
 * @file ADAPTER: a conversa por onde sai uma mensagem automática (S2-F01): a mais recente da
 * pessoa no canal do template, com o canal WhatsApp ativo. Só lê.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * A pessoa tem algum contato bloqueado (S2-G08)? Conta o contato ligado a ela pelo `lead_id` ou
 * por uma conversa dela (o mesmo alcance da exportação do titular). Conservador: um bloqueio em
 * qualquer canal da pessoa basta para as automações calarem.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<boolean>}
 */
export async function pessoaTemContatoBloqueado(tenantId, pessoaId) {
  const linhas = /** @type {{ bloqueado: boolean }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.contatos_canal ct
            WHERE
              ct.tenant_id = ${tenantId}::uuid
              AND ct.bloqueado_em IS NOT NULL
              AND (
                ct.lead_id = ${pessoaId}::uuid
                OR ct.id IN (
                  SELECT
                    v.contato_id
                  FROM
                    modulo_atendimento.conversas v
                  WHERE
                    v.tenant_id = ${tenantId}::uuid
                    AND v.lead_id = ${pessoaId}::uuid
                )
              )
          ) AS bloqueado
      `,
    )
  );

  return linhas[0]?.bloqueado === true;
}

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
