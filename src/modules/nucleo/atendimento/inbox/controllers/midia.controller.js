/**
 * @file Controller HTTP da mídia de uma mensagem pelo inbox (S1-E05): devolve a URL assinada
 * curta do C5 para a prévia e o player de áudio.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DO_INBOX } from '../constants.js';
import { midiaDaMensagemParamSchema } from '../schemas/midia.schema.js';
import { obterMidiaDaMensagem } from '../services/midia.service.js';

/**
 * CONTROLLER: `GET /atendimento/conversas/:conversaId/mensagens/:mensagemId/midia`. A equipe
 * (MASTER, DONO, OPERADOR) com a flag `atendimento.inbox`; a visibilidade da conversa (EQP-06),
 * o 404 e o 410 são do service. Responde `{ url, expiraEm, mime, nome, tamanho }`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotaDaMidia(app) {
  const opcoes = {
    preHandler: [requireRole(PAPEIS_DO_INBOX), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.get(
    '/atendimento/conversas/:conversaId/mensagens/:mensagemId/midia',
    opcoes,
    async (req, reply) => {
      const { tenantId, userId, role } = req.tenantContext;
      const { conversaId, mensagemId } = midiaDaMensagemParamSchema.parse(req.params);

      return sendSuccess(
        reply,
        await obterMidiaDaMensagem({ tenantId, userId, role }, conversaId, mensagemId),
      );
    },
  );
}
