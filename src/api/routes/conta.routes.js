/**
 * @file Dados da conta (o tenant) para o próprio cliente. Do core, não de um módulo: vale para
 * todo tenant, contratado o módulo que for. O tenant vem do token, nunca do cliente.
 */
import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { listarPagamentosDoTenant } from '#core/tenant/cobranca.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

/**
 * M1 (sprint de negócio, decisão do dono em 10/12): só o DONO vê os
 * pagamentos da conta; o OPERADOR recebe 403.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerContaRoutes(app) {
  const soDono = { preHandler: [authenticateHook, requireRole([ROLES.DONO])] };

  app.get('/conta/pagamentos', soDono, async (req, reply) =>
    sendSuccess(reply, await listarPagamentosDoTenant(req.tenantContext.tenantId)),
  );
}
