/**
 * @file Controller HTTP da auditoria das respostas do bot (S1-D09, SEG-05).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DA_AUDITORIA, PAPEIS_DA_FONTE } from '../constants.js';
import {
  conversaDaAuditoriaParamSchema,
  mensagemDaFonteParamSchema,
  paginaDaAuditoriaQuerySchema,
} from '../schemas/auditoria.schema.js';
import { consultarAuditoriaDaConversa } from '../services/auditoria.service.js';
import { consultarFonteDaResposta } from '../services/fonte-da-resposta.service.js';

/**
 * CONTROLLER: DONO e MASTER, flag `atendimento.inbox` (o histórico continua legível com a IA
 * desligada).
 *
 * - `GET /atendimento/conversas/:conversaId/auditoria-bot?limite=&cursor=`
 * - `GET /atendimento/conversas/:conversaId/mensagens/:mensagemId/fonte` (S2-C04): DONO e
 *   OPERADOR que veem a conversa; de onde veio a resposta do bot, sem texto de documento além de
 *   um trecho curto mascarado.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaAuditoria(app) {
  const opcoes = {
    preHandler: [requireRole([...PAPEIS_DA_AUDITORIA]), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.get('/atendimento/conversas/:conversaId/auditoria-bot', opcoes, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { conversaId } = conversaDaAuditoriaParamSchema.parse(req.params);
    const pagina = paginaDaAuditoriaQuerySchema.parse(req.query ?? {});

    return sendSuccess(
      reply,
      await consultarAuditoriaDaConversa({ tenantId, userId, role }, conversaId, pagina),
    );
  });

  const opcoesDaFonte = {
    preHandler: [requireRole([...PAPEIS_DA_FONTE]), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.get(
    '/atendimento/conversas/:conversaId/mensagens/:mensagemId/fonte',
    opcoesDaFonte,
    async (req, reply) => {
      const { tenantId, userId, role } = req.tenantContext;
      const { conversaId, mensagemId } = mensagemDaFonteParamSchema.parse(req.params);

      return sendSuccess(
        reply,
        await consultarFonteDaResposta({ tenantId, userId, role }, { conversaId, mensagemId }),
      );
    },
  );
}
