/**
 * @file Acesso pelo status do tenant (M1 da sprint de negócio): quais status bloqueiam, o erro
 * de cada um e a leitura do status com cache, para o login e para o que roda sem usuário
 * (webhook, bot).
 */
import { cacheDel, lerComCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * Decisão do dono (10/12): `suspenso` e `cancelado` bloqueiam tudo (login,
 * bot, envio, jobs); `trial`, `active` e `past_due` têm acesso normal. Só
 * o login, o MFA, a ativação de senha e o refresh conferem: o token já
 * emitido vale até expirar (15 min).
 */
export const STATUS_BLOQUEADOS = Object.freeze([TENANT_STATUS.SUSPENSO, TENANT_STATUS.CANCELADO]);

const ERRO_POR_STATUS = Object.freeze({
  [TENANT_STATUS.SUSPENSO]: {
    code: ERROR_CODES.TENANT_SUSPENSO,
    message: 'O acesso desta conta está suspenso',
  },
  [TENANT_STATUS.CANCELADO]: {
    code: ERROR_CODES.TENANT_CANCELADO,
    message: 'Esta conta foi cancelada',
  },
});

const TTL_CACHE_SEGUNDOS = 30;

/** @param {string} tenantId */
const chaveCache = (tenantId) => `tenant-status:${tenantId}`;

/** @param {string | null | undefined} status */
export function tenantBloqueado(status) {
  return STATUS_BLOQUEADOS.includes(/** @type {string} */ (status));
}

/** @param {string} status */
function erroDoStatus(status) {
  return new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, ...ERRO_POR_STATUS[status] });
}

/**
 * Portão do login, do MFA, da ativação e do refresh, depois de a credencial
 * conferir (quem erra a senha não descobre o status). O MASTER fica isento:
 * o painel não pode se trancar.
 *
 * @param {{ role: string, tenant?: { status: string } | null }} usuario
 */
export function exigirAcessoDoUsuario(usuario) {
  const status = usuario.tenant?.status;

  if (usuario.role !== ROLES.MASTER && tenantBloqueado(status)) {
    throw erroDoStatus(/** @type {string} */ (status));
  }
}

/**
 * Status atual do tenant, com o mesmo cache dos módulos (Redis quando há):
 * a troca pelo painel invalida e vale na hora em todas as instâncias.
 * Tenant que não existe devolve `null`, e o MASTER sem tenant no token
 * (`tenantId: null`, rbac.js) também.
 *
 * @param {string | null} tenantId
 * @returns {Promise<string | null>}
 */
export async function statusDoTenant(tenantId) {
  if (!tenantId) {
    return null;
  }

  return lerComCache(chaveCache(tenantId), TTL_CACHE_SEGUNDOS, async () => {
    const tenant = await getAdminClient().tenant.findUnique({
      where: { id: tenantId },
      select: { status: true },
    });

    return tenant?.status ?? null;
  });
}

/**
 * O que roda sem usuário (webhook, bot) pergunta aqui. Tenant inexistente
 * conta como bloqueado: nada roda para um tenant apagado.
 *
 * @param {string} tenantId
 */
export async function tenantLiberado(tenantId) {
  const status = await statusDoTenant(tenantId);

  return status !== null && !tenantBloqueado(status);
}

/**
 * Chamado depois de cada troca de status (`TenantManagement`).
 *
 * @param {string} tenantId
 */
export function invalidarStatusDoTenant(tenantId) {
  return cacheDel(chaveCache(tenantId));
}
