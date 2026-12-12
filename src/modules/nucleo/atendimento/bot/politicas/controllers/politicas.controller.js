/**
 * @file Controller HTTP das políticas do bot (S2-AJ05): GET e PUT só do DONO, com a flag
 * `atendimento.ia`. O papel é conferido antes do corpo; a validação é do esquema da chave.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { PAPEIS_QUE_CONFIGURAM } from '#modules/nucleo/atendimento/ferramentas/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { definirPoliticas, obterPoliticas } from '../services/politicas.service.js';

/**
 * - `GET /atendimento/configuracao/politicas` (só DONO, `atendimento.ia`)
 * - `PUT /atendimento/configuracao/politicas` com `{ fechamento, geografia }` (só DONO; o esquema
 *   da chave valida, 400 com `fields.valor.*`)
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasPoliticas(app) {
  const dono = {
    preHandler: [requireRole([...PAPEIS_QUE_CONFIGURAM]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const rota = '/atendimento/configuracao/politicas';

  app.get(rota, dono, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await obterPoliticas(req.tenantContext.tenantId));
  });

  app.put(rota, dono, async (req, reply) =>
    sendSuccess(reply, await definirPoliticas(atorDoDono(req), req.body)),
  );
}

/**
 * O dono que grava. O tenant e o autor vêm do token, nunca do corpo.
 *
 * @param {import('fastify').FastifyRequest} req
 * @returns {import('#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js').AtorDoDono}
 */
function atorDoDono(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, usuarioId: userId, papel: role, origem: 'usuario' };
}
