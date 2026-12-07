/**
 * @file Controller HTTP das instruções do bot (CFG-04): leitura e gravação do texto do dono.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { instrucoesBodySchema } from '../schemas/instrucoes.schema.js';
import { definirInstrucoes, obterInstrucoes } from '../services/instrucoes.service.js';

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia`. HTTP fino; limite e HTML no service.
 *
 * - `GET /atendimento/configuracao/instrucoes`: texto atual e limite.
 * - `PUT /atendimento/configuracao/instrucoes` com `{ instrucoes }`: grava (vazio apaga).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasInstrucoes(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const url = '/atendimento/configuracao/instrucoes';

  app.get(url, opcoes, async (req, reply) =>
    sendSuccess(reply, await obterInstrucoes(req.tenantContext.tenantId)),
  );

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { instrucoes } = instrucoesBodySchema.parse(req.body);

    return sendSuccess(reply, await definirInstrucoes(tenantId, { instrucoes, usuarioId: userId }));
  });
}
