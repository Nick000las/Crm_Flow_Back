/**
 * @file Log de acessos (M4) e registro de exportações (M5) para o MASTER: consulta geral e
 * por tenant. Só leitura; quem grava são o login, a impersonação e a exportação.
 */
import { z } from 'zod';

import { listarAcessos } from '#core/acessos/acessos.js';
import { EVENTO_ACESSO, LIMITES_ACESSO } from '#core/acessos/constants.js';
import { listarExportacoes, paginacaoDasExportacoesSchema } from '#core/acessos/exportacoes.js';
import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { TenantManagement } from '#core/tenant/management.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

const filtroQuerySchema = z.object({
  usuarioId: z.string().uuid().optional(),
  evento: z
    .enum(/** @type {[string, ...string[]]} */ (Object.values(EVENTO_ACESSO)))
    .optional(),
  de: z.coerce.date().optional(),
  ate: z.coerce.date().optional(),
  pagina: z.coerce.number().int().positive().default(1),
  tamanho: z.coerce
    .number()
    .int()
    .positive()
    .max(LIMITES_ACESSO.POR_PAGINA_MAX)
    .default(LIMITES_ACESSO.POR_PAGINA_MAX),
});

const geralQuerySchema = filtroQuerySchema.extend({ tenantId: z.string().uuid().optional() });

const idParamSchema = z.object({ id: z.string().uuid() });

/**
 * Decisão do dono (11/12): só o MASTER vê o log de acessos.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerAdminAcessosRoutes(app) {
  const soMaster = { preHandler: [authenticateHook, requireRole([ROLES.MASTER])] };

  app.get('/admin/acessos', soMaster, async (req, reply) =>
    sendSuccess(reply, await listarAcessos(geralQuerySchema.parse(req.query))),
  );

  app.get('/admin/tenants/:id/acessos', soMaster, async (req, reply) => {
    const { id: tenantId } = idParamSchema.parse(req.params);

    await TenantManagement.getTenantById(tenantId);

    return sendSuccess(
      reply,
      await listarAcessos({ ...filtroQuerySchema.parse(req.query), tenantId }),
    );
  });

  // M5: o registro de exportações do tenant (o DONO lê o dele pelo CRM).
  app.get('/admin/tenants/:id/exportacoes', soMaster, async (req, reply) => {
    const { id: tenantId } = idParamSchema.parse(req.params);

    await TenantManagement.getTenantById(tenantId);

    return sendSuccess(
      reply,
      await listarExportacoes(tenantId, paginacaoDasExportacoesSchema.parse(req.query)),
    );
  });
}
