/**
 * @file Controller HTTP do resumo para o atendente no transbordo (S1-D05, TRA-03).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import {
  PAPEIS_DO_INBOX,
  PAPEIS_QUE_AGEM_NO_INBOX,
} from '#modules/nucleo/atendimento/inbox/constants.js';
import { conversaParamSchema } from '#modules/nucleo/atendimento/inbox/schemas/vinculo.schema.js';
import { sendSuccess } from '#shared/http/response.js';

import { gerarResumoComIA, obterResumoDoTransbordo } from '../services/resumo.service.js';

const ROTA = '/atendimento/conversas/:conversaId/resumo-do-transbordo';

/**
 * CONTROLLER: com a flag `atendimento.inbox`.
 *
 * - `GET`: a equipe (MASTER, DONO, OPERADOR); não gasta IA.
 * - `POST`: DONO e OPERADOR; pede o texto à IA (o MASTER só lê).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoResumo(app) {
  /** @param {readonly string[]} papeis */
  const opcoes = (papeis) => ({
    preHandler: [requireRole(papeis), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  });

  /** @param {typeof obterResumoDoTransbordo} servico */
  const responder = (servico) => async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);
    const { tenantId, userId, role } = req.tenantContext;

    return sendSuccess(reply, await servico({ tenantId, userId, role }, conversaId));
  };

  app.get(ROTA, opcoes(PAPEIS_DO_INBOX), responder(obterResumoDoTransbordo));
  app.post(ROTA, opcoes(PAPEIS_QUE_AGEM_NO_INBOX), responder(gerarResumoComIA));
}
