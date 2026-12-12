/**
 * @file Guia de configuração do tenant (M3 da sprint de negócio). Do core: os itens vêm dos
 * módulos contratados pela API pública de cada um.
 */
import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { ROTA_BLOQUEADA_NA_IMPERSONACAO } from '#core/impersonacao/constants.js';
import { calcularOnboarding, dispensarOnboarding } from '#core/onboarding/onboarding.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

/**
 * Decisões do dono (11/12): só o DONO vê e dispensa o guia (OPERADOR e
 * MASTER recebem 403); o estado de cada item vem dos dados, sem marcação
 * manual. O painel do MASTER fica em `admin-tenants.routes.js`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerOnboardingRoutes(app) {
  const soDono = { preHandler: [authenticateHook, requireRole([ROLES.DONO])] };

  app.get('/onboarding', soDono, async (req, reply) =>
    sendSuccess(reply, await calcularOnboarding(req.tenantContext.tenantId)),
  );

  // O suporte não dispensa o guia pelo cliente (M4).
  app.post(
    '/onboarding/dispensar',
    { ...soDono, config: ROTA_BLOQUEADA_NA_IMPERSONACAO },
    async (req, reply) =>
    sendSuccess(reply, await dispensarOnboarding(req.tenantContext.tenantId)),
  );
}
