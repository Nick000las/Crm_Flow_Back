/**
 * @file Controller HTTP da chave "entender documentos" (S3-F04, ENT-05).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { botBodySchema } from '#modules/nucleo/atendimento/configuracao/schemas/bot.schema.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  definirEntenderDocumentos,
  obterEntenderDocumentos,
} from '../services/entender-documentos.service.js';

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia`, como "entender imagens".
 *
 * - `GET /atendimento/configuracao/entender-documentos`: `{ ligado, limites }`.
 * - `PUT /atendimento/configuracao/entender-documentos` com `{ ligado }`: padrão desligado.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeEntenderDocumentos(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const url = '/atendimento/configuracao/entender-documentos';

  app.get(url, opcoes, async (req, reply) =>
    sendSuccess(reply, await obterEntenderDocumentos(req.tenantContext.tenantId)),
  );

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { ligado } = botBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await definirEntenderDocumentos(tenantId, { ligado, usuarioId: userId }),
    );
  });
}
