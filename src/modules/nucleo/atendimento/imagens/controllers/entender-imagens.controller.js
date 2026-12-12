/**
 * @file Controller HTTP da chave "entender imagens" (S2-D05, ENT-04).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { botBodySchema } from '#modules/nucleo/atendimento/configuracao/schemas/bot.schema.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  definirEntenderImagens,
  obterEntenderImagens,
} from '../services/entender-imagens.service.js';

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia`, como as outras configurações do bot.
 *
 * - `GET /atendimento/configuracao/entender-imagens`: `{ ligado, disponivel, limites }`.
 * - `PUT /atendimento/configuracao/entender-imagens` com `{ ligado }`: liga ou desliga (padrão
 *   desligado: o recurso custa tokens e manda a foto a um provedor de IA).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeEntenderImagens(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const url = '/atendimento/configuracao/entender-imagens';

  app.get(url, opcoes, async (req, reply) =>
    sendSuccess(reply, await obterEntenderImagens(req.tenantContext.tenantId)),
  );

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { ligado } = botBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await definirEntenderImagens(tenantId, { ligado, usuarioId: userId }),
    );
  });
}
