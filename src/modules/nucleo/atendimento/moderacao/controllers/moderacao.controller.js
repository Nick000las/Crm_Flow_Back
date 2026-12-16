/**
 * @file Controller HTTP da moderação da conversa (S2-G08). Todas as rotas exigem a flag
 * `atendimento.inbox`; o BOT não tem login e não passa aqui.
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

import {
  bloqueioBodySchema,
  mensagemParamSchema,
  ofensivaBodySchema,
} from '../schemas/moderacao.schema.js';
import {
  definirBloqueioDaConversa,
  lerBloqueioDaConversa,
  marcarMensagemOfensiva,
} from '../services/moderacao.service.js';

/**
 * - `GET .../contato/bloqueio`: a equipe que vê a conversa (MASTER, DONO, OPERADOR).
 * - `PUT .../contato/bloqueio` `{ bloqueado }`: DONO e OPERADOR.
 * - `PUT /atendimento/mensagens/:mensagemId/ofensiva` `{ ofensiva }`: DONO e OPERADOR.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaModeracao(app) {
  const flag = exigirFeature(ATENDIMENTO_FEATURES.INBOX);
  const leitura = { preHandler: [requireRole(PAPEIS_DO_INBOX), flag] };
  const escrita = { preHandler: [requireRole(PAPEIS_QUE_AGEM_NO_INBOX), flag] };

  app.get('/atendimento/conversas/:conversaId/contato/bloqueio', leitura, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);

    return sendSuccess(reply, await lerBloqueioDaConversa(leitorDaRequisicao(req), conversaId));
  });

  app.put('/atendimento/conversas/:conversaId/contato/bloqueio', escrita, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);
    const entrada = bloqueioBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await definirBloqueioDaConversa(leitorDaRequisicao(req), conversaId, entrada),
    );
  });

  app.put('/atendimento/mensagens/:mensagemId/ofensiva', escrita, async (req, reply) => {
    const { mensagemId } = mensagemParamSchema.parse(req.params);
    const entrada = ofensivaBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await marcarMensagemOfensiva(leitorDaRequisicao(req), mensagemId, entrada),
    );
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
