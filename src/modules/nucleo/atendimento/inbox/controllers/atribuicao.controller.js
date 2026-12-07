/**
 * @file Controller HTTP de atribuir, transferir e do histórico da conversa (S1-E03).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DO_INBOX } from '../constants.js';
import { atribuirBodySchema, transferirBodySchema } from '../schemas/atribuicao.schema.js';
import { conversaParamSchema } from '../schemas/vinculo.schema.js';
import {
  atribuirConversa,
  destinosDaTransferencia,
  historicoDaConversa,
  transferirConversa,
} from '../services/atribuicao.service.js';

/**
 * CONTROLLER: a equipe com a flag `atendimento.inbox`; o papel fino (OPERADOR, DONO, MASTER só lê)
 * é do service.
 *
 * - `POST /atendimento/conversas/:conversaId/atribuir` com `{ paraUsuarioId? }`
 * - `POST /atendimento/conversas/:conversaId/transferir` com `{ paraUsuarioId, nota? }`
 * - `GET /atendimento/conversas/:conversaId/historico`
 * - `GET /atendimento/usuarios-para-transferencia`
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeAtribuicao(app) {
  const opcoes = {
    preHandler: [requireRole(PAPEIS_DO_INBOX), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.post('/atendimento/conversas/:conversaId/atribuir', opcoes, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);
    const entrada = atribuirBodySchema.parse(req.body ?? {});

    return sendSuccess(reply, await atribuirConversa(leitorDaRequisicao(req), conversaId, entrada));
  });

  app.post('/atendimento/conversas/:conversaId/transferir', opcoes, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);
    const entrada = transferirBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await transferirConversa(leitorDaRequisicao(req), conversaId, entrada),
    );
  });

  app.get('/atendimento/conversas/:conversaId/historico', opcoes, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);

    return sendSuccess(reply, await historicoDaConversa(leitorDaRequisicao(req), conversaId));
  });

  app.get('/atendimento/usuarios-para-transferencia', opcoes, async (req, reply) =>
    sendSuccess(reply, await destinosDaTransferencia(leitorDaRequisicao(req))),
  );
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
