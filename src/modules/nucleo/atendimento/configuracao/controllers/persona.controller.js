/**
 * @file Controller HTTP do tom e do nome do assistente (S1-G04, RESP-01/02).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { personaBodySchema } from '../schemas/persona.schema.js';
import { definirPersona, obterPersona } from '../services/persona.service.js';

/**
 * CONTROLLER: gestão (DONO e MASTER, como a base de conhecimento e os canais), com a flag
 * `atendimento.ia`. HTTP fino: a validação do nome e a invalidação do cache estão no service.
 *
 * - `GET /atendimento/configuracao/persona`: nome, tom e as opções.
 * - `PUT /atendimento/configuracao/persona` com `{ nomeAssistente, tom }`: grava.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaPersona(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO, ROLES.MASTER]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const url = '/atendimento/configuracao/persona';

  app.get(url, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await obterPersona(tenantId));
  });

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const dados = personaBodySchema.parse(req.body);

    return sendSuccess(reply, await definirPersona(tenantId, { ...dados, usuarioId: userId }));
  });
}
