/**
 * @file Controller HTTP do simulador de conversa (S1-G06, TST-01).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { simuladorBodySchema } from '../schemas/simulador.schema.js';
import { simularConversa } from '../services/simulador.service.js';
import { LIMITES_DO_SIMULADOR, URL_DO_SIMULADOR } from '../simulador/constants.js';

/**
 * CONTROLLER: DONO e MASTER, com a flag `atendimento.ia`.
 *
 * `POST /atendimento/simulador` com `{ historico, pessoa?, catalogo?, modoIa? }`: o que o bot
 * faria com a conversa de teste (formato em `docs/produto/atendimento.md`).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoSimulador(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO, ROLES.MASTER]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
    bodyLimit: LIMITES_DO_SIMULADOR.CORPO_EM_BYTES,
  };

  app.post(URL_DO_SIMULADOR, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const simulacao = simuladorBodySchema.parse(req.body);

    return sendSuccess(reply, await simularConversa(tenantId, simulacao, { comFonte: true }));
  });
}
