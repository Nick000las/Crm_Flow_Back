/**
 * @file Controller HTTP da configuração do prazo de aprovação (S1-D02, SOM-07).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DA_CONFIG_DO_PRAZO } from '../constants.js';
import { configDoPrazoBodySchema } from '../schemas/prazo.schema.js';
import { definirConfigDoPrazo, obterConfigDoPrazo } from '../services/prazo.service.js';

/**
 * CONTROLLER: só DONO, flag `atendimento.ia` (como as outras seções do bot).
 *
 * - `GET /atendimento/configuracao/prazo-aprovacao`
 * - `PUT /atendimento/configuracao/prazo-aprovacao` com `{ prazoMinutos, acao }`
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoPrazo(app) {
  const opcoes = {
    preHandler: [
      requireRole([...PAPEIS_DA_CONFIG_DO_PRAZO]),
      exigirFeature(ATENDIMENTO_FEATURES.IA),
    ],
  };
  const url = '/atendimento/configuracao/prazo-aprovacao';

  app.get(url, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await obterConfigDoPrazo(tenantId));
  });

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const entrada = configDoPrazoBodySchema.parse(req.body ?? {});

    return sendSuccess(
      reply,
      await definirConfigDoPrazo(tenantId, { ...entrada, usuarioId: userId }),
    );
  });
}
