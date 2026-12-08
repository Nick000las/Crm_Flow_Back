/**
 * @file Controller HTTP das promessas proibidas do dono (S1-C07, SEG-04).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { promessasBodySchema } from '../schemas/promessas.schema.js';
import { definirPromessas, obterPromessas } from '../services/promessas.service.js';

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia`, como as outras configurações do bot.
 *
 * - `GET /atendimento/configuracao/promessas-proibidas`: a lista do dono, a padrão, os termos das
 *   instruções e os limites.
 * - `PUT /atendimento/configuracao/promessas-proibidas` com `{ promessas: string[] }`: substitui.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasPromessas(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const url = '/atendimento/configuracao/promessas-proibidas';

  app.get(url, opcoes, async (req, reply) =>
    sendSuccess(reply, await obterPromessas(req.tenantContext.tenantId)),
  );

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { promessas } = promessasBodySchema.parse(req.body);

    return sendSuccess(reply, await definirPromessas(tenantId, { promessas, usuarioId: userId }));
  });
}
