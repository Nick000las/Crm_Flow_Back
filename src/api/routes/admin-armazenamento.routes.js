/**
 * @file Rotas administrativas MASTER para resumo e monitoramento do armazenamento privado de arquivos.
 */
import { resumoDoArmazenamento } from '#core/armazenamento/armazenamento.js';
import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { sendSuccess } from '#shared/http/response.js';

/**
 * Uso do armazenamento de arquivos (C5) para a equipe da plataforma. Só
 * MASTER, no padrão das rotas de admin (`admin-tenants.routes.js`).
 *
 * `GET /admin/armazenamento` → `{ usadoBytes, cotaBytes, percentual,
 * porTenant: [{ tenantId, nome, bytes, arquivos }] }`, com a lista do maior
 * para o menor uso.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerAdminArmazenamentoRoutes(app) {
  const protegida = { preHandler: [authenticateHook, requireRole(['MASTER'])] };

  app.get('/admin/armazenamento', protegida, async (req, reply) =>
    sendSuccess(reply, await resumoDoArmazenamento()),
  );
}
