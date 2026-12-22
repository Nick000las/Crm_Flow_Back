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
const MS_POR_DIA = 86_400_000;

/**
 * Decisão do dono (12/12, M5): por 30 dias depois do cancelamento, só o DONO
 * entra, e só para exportar. O token sai com `janelaExportacao`, e o
 * `authenticateHook` só deixa passar as rotas com esta marcação.
 */
export const JANELA_EXPORTACAO_DIAS = 30;

export const CHAVE_JANELA_DE_EXPORTACAO = 'permitidaNaJanelaDeExportacao';

/** `config` da rota que vale na janela de exportação. */
export const ROTA_DA_JANELA_DE_EXPORTACAO = Object.freeze({ [CHAVE_JANELA_DE_EXPORTACAO]: true });

/**
 * Fim da janela, se ainda vale: só o DONO de tenant `cancelado` com data.
 *
 * @param {{ role: string, tenant?: { status: string, canceladoEm?: Date | null } | null }} usuario
 * @param {Date} agora
 * @returns {Date | null}
 */
function fimDaJanela({ role, tenant }, agora) {
  if (role !== ROLES.DONO || tenant?.status !== TENANT_STATUS.CANCELADO || !tenant.canceladoEm) {
    return null;
  }

  const ate = new Date(tenant.canceladoEm.getTime() + JANELA_EXPORTACAO_DIAS * MS_POR_DIA);

  return agora < ate ? ate : null;
}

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
 * o painel não pode se trancar. O DONO de tenant cancelado há menos de 30
 * dias passa com a janela de exportação, que vai no token.
 *
 * @param {{ role: string, tenant?: { status: string, canceladoEm?: Date | null } | null }} usuario
 * @param {Date} [agora]
 * @returns {{ janelaExportacao: { ate: Date } } | null}
 */
export function exigirAcessoDoUsuario(usuario, agora = new Date()) {
  const status = usuario.tenant?.status;

  if (usuario.role === ROLES.MASTER || !tenantBloqueado(status)) {
    return null;
  }

  const ate = fimDaJanela(usuario, agora);

  if (ate) {
    return { janelaExportacao: { ate } };
  }

  throw erroDoStatus(/** @type {string} */ (status));
}

/**
 * O tempo real (sockets) não passa pelo `authenticateHook`: o token da
 * janela de exportação não conecta (M5: na janela, só exportar).
 *
 * @param {unknown} payload  o JWT verificado, antes do schema do socket
 */
export function recusarJanelaDeExportacao(payload) {
  if (/** @type {{ janelaExportacao?: unknown }} */ (payload)?.janelaExportacao) {
    throw erroDoStatus(TENANT_STATUS.CANCELADO);
  }
}

/**
 * O que vai no token da janela (data em ISO, para o JWT e o `/auth/me`).
 *
 * @param {{ janelaExportacao: { ate: Date } } | null} acesso
 */
export function claimsDoAcesso(acesso) {
  return acesso ? { janelaExportacao: { ate: acesso.janelaExportacao.ate.toISOString() } } : {};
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
 * O token vale até 15 minutos depois da suspensão: quem envia algo para fora em nome do tenant
 * confere de novo aqui, e recusa com o erro do status.
 *
 * @param {string} tenantId
 */
export async function exigirTenantLiberado(tenantId) {
  const status = await statusDoTenant(tenantId);

  if (tenantBloqueado(status)) {
    throw erroDoStatus(/** @type {string} */ (status));
  }
}

/**
 * Chamado depois de cada troca de status (`TenantManagement`).
 *
 * @param {string} tenantId
 */
export function invalidarStatusDoTenant(tenantId) {
  return cacheDel(chaveCache(tenantId));
}
