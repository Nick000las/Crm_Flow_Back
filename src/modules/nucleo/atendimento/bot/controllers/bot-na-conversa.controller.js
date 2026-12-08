/**
 * @file Controller HTTP do bot na conversa (S1-D07): ler o estado, devolver a conversa ao bot e
 * pausar o bot com prazo, no inbox.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { PAPEIS_DO_INBOX } from '#modules/nucleo/atendimento/inbox/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  conversaDoBotParamSchema,
  devolverBodySchema,
  pausarBodySchema,
} from '../schemas/bot-na-conversa.schema.js';
import {
  devolverAoBot,
  obterBotDaConversa,
  pausarBot,
} from '../services/bot-na-conversa.service.js';

/**
 * CONTROLLER: a equipe do inbox (MASTER, DONO, OPERADOR) com a flag `atendimento.inbox`. A
 * visibilidade (EQP-06) e o "MASTER só lê" são do service.
 *
 * - `GET /atendimento/conversas/:conversaId/bot`
 * - `POST /atendimento/conversas/:conversaId/bot/devolver`
 * - `POST /atendimento/conversas/:conversaId/bot/pausar` com `{ minutos }`
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoBotNaConversa(app) {
  const opcoes = {
    preHandler: [requireRole([...PAPEIS_DO_INBOX]), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };
  const base = '/atendimento/conversas/:conversaId/bot';

  app.get(base, opcoes, async (req, reply) => {
    const { conversaId } = conversaDoBotParamSchema.parse(req.params);

    return sendSuccess(reply, await obterBotDaConversa(leitorDaRequisicao(req), conversaId));
  });

  app.post(`${base}/devolver`, opcoes, async (req, reply) => {
    const { conversaId } = conversaDoBotParamSchema.parse(req.params);

    devolverBodySchema.parse(req.body ?? {});

    return sendSuccess(reply, await devolverAoBot(leitorDaRequisicao(req), conversaId));
  });

  app.post(`${base}/pausar`, opcoes, async (req, reply) => {
    const { conversaId } = conversaDoBotParamSchema.parse(req.params);
    const entrada = pausarBodySchema.parse(req.body);

    return sendSuccess(reply, await pausarBot(leitorDaRequisicao(req), conversaId, entrada));
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
