/**
 * @file ADAPTER: leitura de `usuarios` pro CRM — só pra validar o responsável de um lead. A FK
 * `leads.usuario_responsavel_id → usuarios(id)` sozinha aceitaria um usuário de OUTRO tenant;
 * aqui o `tenant_id` (WHERE + RLS) garante que o responsável é deste tenant.
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

const FIRST_RESULT_INDEX = 0;

/**
 * ADAPTER: leitura de `usuarios` pro CRM — só pra validar o responsável de
 * um lead. A FK `leads.usuario_responsavel_id → usuarios(id)` sozinha
 * aceitaria um usuário de OUTRO tenant; aqui o `tenant_id` (WHERE + RLS)
 * garante que o responsável é deste tenant.
 *
 * O usuário técnico do Assistente (`role = BOT`, C2) nunca é responsável na
 * Sprint 0: fica fora da validação, da lista de responsáveis e dos
 * candidatos da distribuição. Só os nomes (autoria) o incluem.
 */

/**
 * @param {string} tenantId
 * @param {string} usuarioId
 * @returns {Promise<{ id: string } | undefined>}
 */
export function buscarUsuarioAtivoDoTenant(tenantId, usuarioId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id
      FROM
        usuarios
      WHERE
        id = ${usuarioId}::uuid
        AND tenant_id = ${tenantId}::uuid
        AND ativo = TRUE
        AND role <> ${ROLES.BOT}
    `.then((rows) => rows[FIRST_RESULT_INDEX]),
  );
}

/**
 * Usuários ativos do tenant, pra escolher o responsável de um lead. Só
 * `id`/`nome` — nada de e-mail, papel ou dados de autenticação.
 *
 * @param {string} tenantId
 * @returns {Promise<{ id: string, nome: string }[]>}
 */
export function listarUsuariosAtivosDoTenant(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id,
        nome
      FROM
        usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND ativo = TRUE
        AND role <> ${ROLES.BOT}
      ORDER BY
        nome
    `,
  );
}

/**
 * DONOs ativos do tenant — recebem o resumo dos leads esfriando sem
 * responsável (M9).
 *
 * @param {string} tenantId
 * @returns {Promise<string[]>}
 */
export function listarDonosAtivosDoTenant(tenantId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id
      FROM
        usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND ativo = TRUE
        AND role = ${ROLES.DONO}
      ORDER BY
        id
    `.then((rows) => rows.map((row) => row.id)),
  );
}

/**
 * Usuários ativos com o papel — candidatos da distribuição automática (M12):
 * destino de regra, membro de grupo e o rodízio geral (DONO e OPERADOR).
 *
 * @param {string} tenantId
 * @returns {Promise<{ id: string, nome: string, role: string }[]>}
 */
export function listarUsuariosAtivosComPapel(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        nome,
        role
      FROM
        usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND ativo = TRUE
        AND role <> ${ROLES.BOT}
      ORDER BY
        id
    `,
  );
}

/**
 * Nomes pra exibir (histórico, M16) — ativos e inativos, já que o evento
 * pode ser antigo. Id que não é mais usuário do tenant fica de fora.
 *
 * @param {string} tenantId
 * @param {string[]} ids
 * @returns {Promise<Map<string, string>>}
 */
export function buscarNomesDeUsuarios(tenantId, ids) {
  if (ids.length === 0) {
    return Promise.resolve(new Map());
  }

  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id::text,
        nome
      FROM
        usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ANY (${ids}::UUID[])
    `.then((rows) => new Map(rows.map((row) => [row.id, row.nome]))),
  );
}
