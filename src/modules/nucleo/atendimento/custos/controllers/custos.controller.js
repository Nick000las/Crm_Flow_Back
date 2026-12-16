/**
 * @file Controller HTTP do custo mensal do atendimento (S2-H03).
 */
import { requireRole } from '#core/auth/rbac.js';
import { PAPEIS_DO_USO_DE_IA } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { custosQuerySchema } from '../schemas/custos.schema.js';
import { obterCustosMensais } from '../services/custos.service.js';

/**
 * - `GET /atendimento/custos?meses=12` (DONO e MASTER): os últimos meses, cada um com a IA (total
 *   e por modelo), as mensagens de template por categoria e o total. O valor por mensagem da Meta
 *   é do dono (`PUT /configuracoes/atendimento.custos.meta`); sem ele, só a contagem.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeCustos(app) {
  app.get(
    '/atendimento/custos',
    { preHandler: [requireRole(PAPEIS_DO_USO_DE_IA)] },
    async (req, reply) => {
      const { meses } = custosQuerySchema.parse(req.query);

      reply.header('Cache-Control', 'no-store');

      return sendSuccess(reply, await obterCustosMensais(req.tenantContext.tenantId, { meses }));
    },
  );
}
