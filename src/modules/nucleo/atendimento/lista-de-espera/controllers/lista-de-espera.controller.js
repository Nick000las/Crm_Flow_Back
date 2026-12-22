/**
 * @file Controller HTTP da configuração dos avisos da lista de espera (S3-B02): só o DONO lê e
 * grava. As entradas da lista ficam na agenda (`/agenda/lista-de-espera`).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { configuracaoDaListaDeEsperaSchema } from '../schemas/lista-de-espera.schema.js';
import {
  definirConfiguracaoDaListaDeEspera,
  obterConfiguracaoDaListaDeEspera,
} from '../services/configuracao.service.js';

/**
 * CONTROLLER:
 *
 * - `GET /atendimento/lista-de-espera/configuracao` (DONO): a configuração, os limites e o
 *   template sugerido para a Meta.
 * - `PUT /atendimento/lista-de-espera/configuracao` (DONO): grava a configuração inteira.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaListaDeEspera(app) {
  const gestao = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };
  const url = '/atendimento/lista-de-espera/configuracao';

  app.get(url, gestao, async (req, reply) =>
    sendSuccess(reply, await obterConfiguracaoDaListaDeEspera(req.tenantContext.tenantId)),
  );

  app.put(url, gestao, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const corpo = configuracaoDaListaDeEsperaSchema.parse(req.body);

    return sendSuccess(reply, await definirConfiguracaoDaListaDeEspera(tenantId, corpo, userId));
  });
}
