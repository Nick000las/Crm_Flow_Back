/**
 * @file Controller HTTP da espera para juntar as mensagens picadas (S1-C02, ENT-03).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { esperaBodySchema } from '../schemas/espera.schema.js';
import { definirEspera, obterEspera } from '../services/espera.service.js';

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia`, como as outras configurações do bot.
 *
 * - `GET /atendimento/configuracao/espera-para-agrupar`: `{ segundos, padrao, minimo, maximo }`.
 * - `PUT /atendimento/configuracao/espera-para-agrupar` com `{ segundos }`: grava (2 a 30).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaEspera(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const url = '/atendimento/configuracao/espera-para-agrupar';

  app.get(url, opcoes, async (req, reply) =>
    sendSuccess(reply, await obterEspera(req.tenantContext.tenantId)),
  );

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { segundos } = esperaBodySchema.parse(req.body);

    return sendSuccess(reply, await definirEspera(tenantId, { segundos, usuarioId: userId }));
  });
}
