/**
 * @file RBAC governa ação humana direta (Bloco 8.1) — diferente do Human-in-the-Loop (Bloco
 * 6.2).
 */
import { exigirAceitesLegais, ROTA_SEM_ACEITE_LEGAL } from '#core/legal/portao-legal.js';
import { ROLES_VALIDOS } from '#core/types/module.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { sendError } from '#shared/http/response.js';

/**
 * @typedef {import('#core/types/module.js').TenantContext} TenantContext
 * @typedef {import('#core/types/module.js').Role} Role
 */

const CHAVE_SEM_ACEITE_LEGAL = Object.keys(ROTA_SEM_ACEITE_LEGAL)[0];

/**
 * Confere o access token e, depois, os aceites legais (M2): com documento
 * vigente sem aceite, 403 `ACEITE_LEGAL_PENDENTE` em toda rota autenticada,
 * menos as marcadas com `config: ROTA_SEM_ACEITE_LEGAL` (sessão, logout e
 * as do aceite). O MASTER é isento (`portao-legal.js`).
 *
 * @param {import('fastify').FastifyRequest} req
 * @param {import('fastify').FastifyReply} reply
 */
export async function authenticateHook(req, reply) {
  try {
    const payload = await req.accessJwtVerify();

    if (!isTenantContext(payload)) {
      throw new Error('Payload JWT inválido');
    }

    req.tenantContext = {
      tenantId: payload.tenantId,
      userId: payload.userId,
      role: payload.role,
    };
  } catch {
    return sendError(reply, {
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTH_TOKEN_INVALID,
      message: 'Token inválido ou expirado',
    });
  }

  if (!req.routeOptions.config?.[CHAVE_SEM_ACEITE_LEGAL]) {
    await exigirAceitesLegais(req.tenantContext);
  }
}

/** @param {unknown} payload */
function isTenantContext(payload) {
  if (!payload || typeof payload !== 'object') {
    return false;
  }

  const value = /** @type {Partial<TenantContext>} */ (payload);

  return (
    (typeof value.tenantId === 'string' || (value.tenantId === null && value.role === 'MASTER')) &&
    typeof value.userId === 'string' &&
    // Sem `BOT`: o usuário técnico do Assistente nunca tem JWT válido.
    ROLES_VALIDOS.includes(value.role ?? '')
  );
}

/**
 * RBAC governa ação humana direta (Bloco 8.1) — diferente do Human-in-the-Loop (Bloco 6.2).
 * @param {Role[]} allowedRoles
 */
export function requireRole(allowedRoles) {
  /**
   * @param {import('fastify').FastifyRequest} req
   * @param {import('fastify').FastifyReply} reply
   */
  return async (req, reply) => {
    const ctx = req.tenantContext;

    if (!ctx || !allowedRoles.includes(ctx.role)) {
      return sendError(reply, {
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
        message: 'Permissão insuficiente para esta ação',
      });
    }
  };
}
