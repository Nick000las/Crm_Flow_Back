/**
 * @file ADAPTER: leituras dos gatilhos de etapa (S2-A09, C15 v0) no atendimento: as rotinas ativas
 * do tenant (id e título), as conversas abertas de uma pessoa e a pessoa de uma conversa. Sempre
 * pela RLS do tenant e com `tenant_id` explícito. Não decide nada: só lê.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * As rotinas ativas do tenant (as que podem ser preferidas numa etapa), pelo título.
 *
 * @param {string} tenantId
 * @param {number} limite
 * @returns {Promise<{ id: string, titulo: string }[]>}
 */
export function listarRotinasAtivasDoTenant(tenantId, limite) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::TEXT,
        titulo
      FROM
        modulo_atendimento.rotinas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND ativa
      ORDER BY
        lower(titulo),
        created_at
      LIMIT
        ${limite}::INT
    `,
  );
}

/**
 * As conversas não resolvidas da pessoa do CRM (qualquer canal), as mais recentes primeiro.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, limite: number }} consulta
 * @returns {Promise<string[]>}
 */
export async function listarConversasAbertasDaPessoa(tenantId, { pessoaId, limite }) {
  const linhas = /** @type {{ id: string }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          id::TEXT
        FROM
          modulo_atendimento.conversas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND lead_id = ${pessoaId}::uuid
          AND status <> 'resolvida'
        ORDER BY
          ultima_mensagem_em DESC NULLS LAST,
          id
        LIMIT
          ${limite}::INT
      `,
    )
  );

  return linhas.map((linha) => linha.id);
}

/**
 * A pessoa do CRM ligada à conversa, ou `null` (sem pessoa ou conversa de outro tenant).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<string | null>}
 */
export async function lerPessoaDaConversa(tenantId, conversaId) {
  const linhas = /** @type {{ pessoaId: string | null }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          lead_id::TEXT AS "pessoaId"
        FROM
          modulo_atendimento.conversas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${conversaId}::uuid
      `,
    )
  );

  return linhas[0]?.pessoaId ?? null;
}
