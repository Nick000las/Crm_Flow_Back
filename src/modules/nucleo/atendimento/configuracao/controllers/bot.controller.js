/**
 * @file Controller HTTP da chave do bot (CFG-02): ligar e desligar, geral e por canal.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { botBodySchema, canalDoBotParamSchema } from '../schemas/bot.schema.js';
import {
  definirBotDoCanal,
  definirBotGeral,
  obterConfiguracaoDoBot,
} from '../services/bot.service.js';

/**
 * CONTROLLER: só DONO (papel conferido antes da flag `atendimento.ia`, já que
 * o bot é a IA do atendimento). HTTP fino: as respostas trazem a configuração
 * inteira (chave geral e canais), para a tela atualizar de uma vez.
 *
 * - `GET /atendimento/configuracao/bot`: leitura.
 * - `PUT /atendimento/configuracao/bot` com `{ ligado }`: chave geral.
 * - `PUT /atendimento/configuracao/bot/canais/:canalId` com `{ ligado }`: chave do canal.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoBot(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const url = '/atendimento/configuracao/bot';

  app.get(url, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await obterConfiguracaoDoBot(tenantId));
  });

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { ligado } = botBodySchema.parse(req.body);

    return sendSuccess(reply, await definirBotGeral(tenantId, { ligado, usuarioId: userId }));
  });

  app.put(`${url}/canais/:canalId`, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { canalId } = canalDoBotParamSchema.parse(req.params);
    const { ligado } = botBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await definirBotDoCanal(tenantId, canalId, { ligado, usuarioId: userId }),
    );
  });
}
