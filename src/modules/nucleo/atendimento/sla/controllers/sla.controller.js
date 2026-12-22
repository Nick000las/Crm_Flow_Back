/**
 * @file Controller HTTP do prazo de primeira resposta (S3-C04, S3-C05), com a flag
 * `atendimento.inbox`: `GET /atendimento/sla` (DONO, MASTER) e `PUT` (DONO).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { slaBodySchema } from '../schemas/sla.schema.js';
import { definirSla, obterSla } from '../services/sla.service.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarRotasDoSla(app) {
  const flag = exigirFeature(ATENDIMENTO_FEATURES.INBOX);
  const leitura = { preHandler: [requireRole([ROLES.DONO, ROLES.MASTER]), flag] };
  const dono = { preHandler: [requireRole([ROLES.DONO]), flag] };

  app.get('/atendimento/sla', leitura, async (req, reply) =>
    sendSuccess(reply, await obterSla(leitorDaRequisicao(req))),
  );

  app.put('/atendimento/sla', dono, async (req, reply) => {
    const entrada = slaBodySchema.parse(req.body);

    return sendSuccess(reply, await definirSla(leitorDaRequisicao(req), entrada));
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
