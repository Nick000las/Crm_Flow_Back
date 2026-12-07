/**
 * @file Controller HTTP das leituras do inbox (S1-E01): lista de conversas, cabeçalho de uma
 * conversa e as mensagens dela, com paginação por cursor.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DO_INBOX } from '../constants.js';
import { listarConversasQuerySchema, listarMensagensQuerySchema } from '../schemas/inbox.schema.js';
import { conversaParamSchema } from '../schemas/vinculo.schema.js';
import { listarConversas, listarMensagens, obterConversa } from '../services/inbox.service.js';

/**
 * CONTROLLER: a equipe (MASTER, DONO, OPERADOR) com a flag `atendimento.inbox`. O BOT não tem
 * login e leva 403. A visibilidade de cada conversa (EQP-06) é do service.
 *
 * - `GET /atendimento/conversas?escopo=&status=&limite=&cursor=`
 * - `GET /atendimento/conversas/:conversaId`
 * - `GET /atendimento/conversas/:conversaId/mensagens?limite=&cursor=`
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoInbox(app) {
  const opcoes = {
    preHandler: [requireRole(PAPEIS_DO_INBOX), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.get('/atendimento/conversas', opcoes, async (req, reply) => {
    const filtro = listarConversasQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarConversas(leitorDaRequisicao(req), filtro));
  });

  app.get('/atendimento/conversas/:conversaId', opcoes, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);

    return sendSuccess(reply, await obterConversa(leitorDaRequisicao(req), conversaId));
  });

  app.get('/atendimento/conversas/:conversaId/mensagens', opcoes, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);
    const filtro = listarMensagensQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarMensagens(leitorDaRequisicao(req), conversaId, filtro));
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
