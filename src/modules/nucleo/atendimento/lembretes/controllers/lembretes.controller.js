/**
 * @file Controller HTTP dos lembretes da agenda (S2-B06 e S2-B07): a configuração (só o DONO grava)
 * e o estado dos lembretes de cada reserva (equipe lê).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { PAPEIS_DO_ENVIO } from '#modules/nucleo/atendimento/envio/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { configuracaoBodySchema, consultaPorReservasSchema } from '../schemas/lembretes.schema.js';
import {
  definirConfiguracaoDosLembretes,
  obterConfiguracaoDosLembretes,
} from '../services/configuracao.service.js';
import { estadoDosLembretesPorReserva } from '../services/estado-da-reserva.service.js';

/**
 * CONTROLLER:
 *
 * - `GET /atendimento/lembretes/configuracao` (DONO): a configuração, as opções e os modelos de
 *   template para a Meta.
 * - `PUT /atendimento/lembretes/configuracao` (DONO): grava a configuração inteira.
 * - `GET /atendimento/lembretes/reservas?ids=a,b` (DONO, OPERADOR): o estado dos lembretes e da
 *   anamnese de até 50 reservas.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDosLembretes(app) {
  const gestao = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };
  const equipe = {
    preHandler: [requireRole(PAPEIS_DO_ENVIO), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };
  const url = '/atendimento/lembretes/configuracao';

  app.get(url, gestao, async (req, reply) =>
    sendSuccess(reply, await obterConfiguracaoDosLembretes(req.tenantContext.tenantId)),
  );

  app.put(url, gestao, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const corpo = configuracaoBodySchema.parse(req.body);

    return sendSuccess(reply, await definirConfiguracaoDosLembretes(tenantId, corpo, userId));
  });

  app.get('/atendimento/lembretes/reservas', equipe, async (req, reply) => {
    const { ids } = consultaPorReservasSchema.parse(req.query);

    return sendSuccess(reply, await estadoDosLembretesPorReserva(req.tenantContext.tenantId, ids));
  });
}
