/**
 * @file Controller HTTP dos campos que o bot coleta (CFG-05).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { camposBodySchema } from '../schemas/campos.schema.js';
import { definirCamposDoBot, obterCamposDoBot } from '../services/campos.service.js';

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia`. HTTP fino; a regra do que é liberado está
 * no service.
 *
 * - `GET /atendimento/configuracao/campos`: campos liberados ao Assistente e o que está marcado.
 * - `PUT /atendimento/configuracao/campos` com `{ campos: [{ chave, obrigatorio }] }`: substitui.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDosCampos(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const url = '/atendimento/configuracao/campos';

  app.get(url, opcoes, async (req, reply) =>
    sendSuccess(reply, await obterCamposDoBot(req.tenantContext.tenantId)),
  );

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { campos } = camposBodySchema.parse(req.body);

    return sendSuccess(reply, await definirCamposDoBot(tenantId, { campos, usuarioId: userId }));
  });
}
