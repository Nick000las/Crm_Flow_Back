/**
 * @file Usuários técnicos do tenant, sem senha e sem login: o do Assistente (C2, papel `BOT`)
 * e o do suporte (M4, papel `SUPORTE`).
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { USUARIO_SUPORTE } from '#core/impersonacao/constants.js';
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
 * Cria o usuário técnico do tenant com este papel se ele não existir.
 * Idempotente e seguro contra corrida: o INSERT concorrente cai no `ON
 * CONFLICT DO NOTHING` (índice único parcial por papel) e a leitura seguinte
 * acha o que o outro gravou. Um desativado continua desativado.
 *
 * @param {{ tenantId: string, nome: string, email: string, role: string, ativo: boolean }} usuario
 * @returns {Promise<string>} o id
 */
async function garantirUsuarioTecnico({ tenantId, nome, email, role, ativo }) {
  await getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        usuarios (tenant_id, nome, email, role, ativo)
      VALUES
        (${tenantId}::uuid, ${nome}, ${email}, ${role}, ${ativo})
      ON CONFLICT DO NOTHING
    `,
  );

  const id = await buscarUsuarioTecnico(tenantId, role);

  if (!id) {
    throw new Error(`Usuário técnico ${role} não foi criado no tenant ${tenantId}`);
  }

  return id;
}

/**
 * Id do usuário técnico do tenant com este papel (ativo ou não), ou `null`.
 *
 * @param {string} tenantId
 * @param {string} role
 * @returns {Promise<string | null>}
 */
function buscarUsuarioTecnico(tenantId, role) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id::text
      FROM
        usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND role = ${role}
    `.then((rows) => rows[PRIMEIRA_LINHA]?.id ?? null),
  );
}

/**
 * Cria o bot do tenant se ele não existir (ativo). Bot desativado continua
 * desativado.
 *
 * @param {string} tenantId
 * @returns {Promise<string>} o id do bot
 */
export function garantirUsuarioBot(tenantId) {
  return garantirUsuarioTecnico({
    tenantId,
    nome: NOME_DO_BOT,
    email: emailDoBot(tenantId),
    role: ROLES.BOT,
    ativo: true,
  });
}

/**
 * Id do bot do tenant (ativo ou não), ou `null` se o tenant não tem bot.
 *
 * @param {string} tenantId
 * @returns {Promise<string | null>}
 */
export function buscarUsuarioBot(tenantId) {
  return buscarUsuarioTecnico(tenantId, ROLES.BOT);
}

/**
 * `suporte+<tenantId>@suporte.invalid`.
 *
 * @param {string} tenantId
 */
export function emailDoSuporte(tenantId) {
  return `${USUARIO_SUPORTE.PREFIXO_EMAIL}${tenantId.toLowerCase()}@${USUARIO_SUPORTE.DOMINIO_EMAIL}`;
}

/**
 * Usuário técnico "Suporte Matiz" (M4): autor do que o suporte faz numa
 * impersonação no modo `acao`. Nasce e fica inativo (CHECK da migration
 * 0110), então nenhuma lista, seletor, destinatário nem login o considera; o
 * acesso dele vem só do token da sessão aprovada pelo DONO.
 *
 * @param {string} tenantId
 * @returns {Promise<string>} o id
 */
export function garantirUsuarioSuporte(tenantId) {
  return garantirUsuarioTecnico({
    tenantId,
    nome: USUARIO_SUPORTE.NOME,
    email: emailDoSuporte(tenantId),
    role: ROLES.SUPORTE,
    ativo: false,
  });
}
