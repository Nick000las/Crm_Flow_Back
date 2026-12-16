/**
 * @file Controller HTTP da situação da conversa (S2-G05, INB-15): resolver, pendente, adiar e
 * retomar. Exige a flag `atendimento.inbox` e quem age no inbox (DONO e OPERADOR; o MASTER só lê).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_QUE_AGEM_NO_INBOX } from '../constants.js';
import { alterarSituacaoBodySchema } from '../schemas/situacao.schema.js';
import { conversaParamSchema } from '../schemas/vinculo.schema.js';
import { alterarSituacaoDaConversa } from '../services/situacao.service.js';

/**
 * - `PATCH /atendimento/conversas/:conversaId/situacao` `{ acao, atalho?, ate? }`, com `acao` em
 *   `resolver`, `pendente`, `adiar` (com `atalho` `1h`, `amanha` ou `proxima_semana`, ou `ate` em
 *   ISO com fuso) e `retomar`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaSituacao(app) {
  const escrita = {
    preHandler: [requireRole(PAPEIS_QUE_AGEM_NO_INBOX), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.patch('/atendimento/conversas/:conversaId/situacao', escrita, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);
    const entrada = alterarSituacaoBodySchema.parse(req.body);
    const { tenantId, userId, role } = req.tenantContext;

    return sendSuccess(
      reply,
      await alterarSituacaoDaConversa({ tenantId, userId, role }, conversaId, entrada),
    );
  });
}
