/**
 * @file Controller HTTP da configuração do transbordo (S1-D04): o que o dono acrescenta às listas
 * padrão de pedido de humano e de palavras de risco, e os assuntos que sempre vão para humano.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DA_CONFIG_DO_TRANSBORDO } from '../constants.js';
import { configDoTransbordoBodySchema } from '../schemas/config.schema.js';
import {
  definirConfigDoTransbordo,
  obterConfigDoTransbordo,
} from '../services/transbordo.service.js';

/**
 * CONTROLLER: só DONO, flag `atendimento.ia` (como as outras seções do bot).
 *
 * - `GET /atendimento/configuracao/transbordo`
 * - `PUT /atendimento/configuracao/transbordo` com `{ pedidoHumano, palavrasDeRisco, assuntosParaHumano }`
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaConfigDoTransbordo(app) {
  const opcoes = {
    preHandler: [
      requireRole([...PAPEIS_DA_CONFIG_DO_TRANSBORDO]),
      exigirFeature(ATENDIMENTO_FEATURES.IA),
    ],
  };
  const url = '/atendimento/configuracao/transbordo';

  app.get(url, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await obterConfigDoTransbordo(tenantId));
  });

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const entrada = configDoTransbordoBodySchema.parse(req.body ?? {});

    return sendSuccess(
      reply,
      await definirConfigDoTransbordo(tenantId, { ...entrada, usuarioId: userId }),
    );
  });
}
