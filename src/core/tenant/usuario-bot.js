/**
 * @file Usuário técnico do Assistente (C2, docs/bot/contratos.md): um por tenant, com papel `BOT`, sem senha e sem login. Existe para dar auto…
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

/**
 * Usuário técnico do Assistente (C2, docs/bot/contratos.md): um por tenant,
 * com papel `BOT`, sem senha e sem login. Existe para dar autoria própria ao
 * que o Assistente faz (histórico, atividades), lida pelo join com `usuarios`.
 *
 * - Nunca é apagado, só desativado. Desativado, não volta sozinho a ativo.
 * - O login o trata como e-mail inexistente: `ROLES_VALIDOS` não tem `BOT`.
 * - Fica fora de toda lista de responsáveis (o CRM filtra o papel).
 *
 * Um bot por tenant é garantido no banco (`uq_usuarios_bot_por_tenant`,
 * migration 0052), e o e-mail único global (`usuarios_email_lower_key`) não
 * colide porque leva o id do tenant.
 */

/** Nome exibido como autor. */
export const NOME_DO_BOT = 'Assistente';

/** Domínio reservado (RFC 2606): nenhum e-mail é entregue nele. */
export const DOMINIO_EMAIL_DO_BOT = 'assistente.invalid';

/** Prefixo da parte local do e-mail do bot. */
export const PREFIXO_EMAIL_DO_BOT = 'bot+';

const PRIMEIRA_LINHA = 0;

/**
 * `bot+<tenantId>@assistente.invalid`.
 *
 * @param {string} tenantId
 */
export function emailDoBot(tenantId) {
  return `${PREFIXO_EMAIL_DO_BOT}${tenantId.toLowerCase()}@${DOMINIO_EMAIL_DO_BOT}`;
}

/**
 * Cria o bot do tenant se ele não existir. Idempotente e seguro contra
 * corrida: o INSERT concorrente cai no `ON CONFLICT DO NOTHING` e a leitura
 * seguinte acha o que o outro gravou. Bot desativado continua desativado.
 *
 * @param {string} tenantId
 * @returns {Promise<string>} o id do bot
 */
export async function garantirUsuarioBot(tenantId) {
  await getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        usuarios (tenant_id, nome, email, role, ativo)
      VALUES
        (${tenantId}::uuid, ${NOME_DO_BOT}, ${emailDoBot(tenantId)}, ${ROLES.BOT}, TRUE)
      ON CONFLICT DO NOTHING
    `,
  );

  const id = await buscarUsuarioBot(tenantId);

  if (!id) {
    throw new Error(`Usuário técnico do Assistente não foi criado no tenant ${tenantId}`);
  }

  return id;
}

/**
 * Id do bot do tenant (ativo ou não), ou `null` se o tenant não tem bot.
 *
 * @param {string} tenantId
 * @returns {Promise<string | null>}
 */
export function buscarUsuarioBot(tenantId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id::text
      FROM
        usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND role = ${ROLES.BOT}
    `.then((rows) => rows[PRIMEIRA_LINHA]?.id ?? null),
  );
}
