/**
 * @file Controller HTTP do copiloto do atendente (S2-G01, S2-G02): sugerir resposta, melhorar o
 * texto e resumir a conversa, a pedido do atendente no inbox.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DO_COPILOTO } from '../constants.js';
import {
  consultaBodySchema,
  conversaDoCopilotoParamSchema,
  melhorarTextoBodySchema,
  semCorpoSchema,
} from '../schemas/copiloto.schema.js';
import { consultarBase } from '../services/consulta.service.js';
import { melhorarTexto, resumirConversa, sugerirResposta } from '../services/copiloto.service.js';

/**
 * CONTROLLER: DONO e OPERADOR com a flag `atendimento.inbox`. Visibilidade da conversa (EQP-06),
 * flag de IA e teto do mês são do service. Nenhuma rota envia mensagem.
 *
 * - `POST /atendimento/conversas/:conversaId/copiloto/sugestao`
 * - `POST /atendimento/conversas/:conversaId/copiloto/melhorar` com `{ texto }`
 * - `POST /atendimento/conversas/:conversaId/copiloto/resumo`
 * - `POST /atendimento/conversas/:conversaId/copiloto/consulta` com `{ pergunta }` (S3-D06)
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoCopiloto(app) {
  const opcoes = {
    preHandler: [requireRole([...PAPEIS_DO_COPILOTO]), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };
  const base = '/atendimento/conversas/:conversaId/copiloto';

  app.post(`${base}/sugestao`, opcoes, async (req, reply) => {
    const { conversaId } = conversaDoCopilotoParamSchema.parse(req.params);

    semCorpoSchema.parse(req.body ?? {});

    return sendSuccess(reply, await sugerirResposta(leitorDaRequisicao(req), conversaId));
  });

  app.post(`${base}/melhorar`, opcoes, async (req, reply) => {
    const { conversaId } = conversaDoCopilotoParamSchema.parse(req.params);
    const { texto } = melhorarTextoBodySchema.parse(req.body);

    return sendSuccess(reply, await melhorarTexto(leitorDaRequisicao(req), conversaId, texto));
  });

  app.post(`${base}/consulta`, opcoes, async (req, reply) => {
    const { conversaId } = conversaDoCopilotoParamSchema.parse(req.params);
    const { pergunta } = consultaBodySchema.parse(req.body);

    return sendSuccess(reply, await consultarBase(leitorDaRequisicao(req), conversaId, pergunta));
  });

  app.post(`${base}/resumo`, opcoes, async (req, reply) => {
    const { conversaId } = conversaDoCopilotoParamSchema.parse(req.params);

    semCorpoSchema.parse(req.body ?? {});

    return sendSuccess(reply, await resumirConversa(leitorDaRequisicao(req), conversaId));
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
