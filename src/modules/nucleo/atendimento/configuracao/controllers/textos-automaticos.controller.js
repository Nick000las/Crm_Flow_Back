/**
 * @file Controller HTTP dos textos automáticos do bot (S1-C09): leitura e gravação.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { textosAutomaticosBodySchema } from '../schemas/textos-automaticos.schema.js';
import {
  definirTextosAutomaticos,
  obterTextosAutomaticos,
} from '../services/textos-automaticos.service.js';

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia`.
 *
 * - `GET /atendimento/configuracao/mensagens-automaticas`: os três textos, as horas e limites.
 * - `PUT /atendimento/configuracao/mensagens-automaticas` com `{ boasVindas, foraDoHorario,
 *   inatividade, inatividadeHoras }`: substitui tudo; texto vazio desliga.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDosTextosAutomaticos(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const url = '/atendimento/configuracao/mensagens-automaticas';

  app.get(url, opcoes, async (req, reply) =>
    sendSuccess(reply, await obterTextosAutomaticos(req.tenantContext.tenantId)),
  );

  app.put(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const dados = textosAutomaticosBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await definirTextosAutomaticos(tenantId, { ...dados, usuarioId: userId }),
    );
  });
}
