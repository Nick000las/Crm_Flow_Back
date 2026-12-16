/**
 * @file Controller HTTP das respostas rápidas (S2-G03, INB-05). Todas as rotas exigem a flag
 * `atendimento.inbox`; o BOT não tem login e não passa aqui.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { PAPEIS_DO_INBOX } from '#modules/nucleo/atendimento/inbox/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_QUE_GERENCIAM_RESPOSTAS } from '../constants.js';
import {
  criarRespostaBodySchema,
  editarRespostaBodySchema,
  listarRespostasQuerySchema,
  respostaParamSchema,
} from '../schemas/respostas-rapidas.schema.js';
import {
  apagarRespostaRapida,
  criarRespostaRapida,
  editarRespostaRapida,
  listarRespostasRapidas,
} from '../services/respostas-rapidas.service.js';

/**
 * CONTROLLER:
 *
 * - `GET /atendimento/respostas-rapidas?incluirDesativadas=`: a equipe (MASTER, DONO, OPERADOR);
 * - `POST`, `PATCH /:respostaId` e `DELETE /:respostaId`: só o DONO gerencia.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasRespostasRapidas(app) {
  const flag = exigirFeature(ATENDIMENTO_FEATURES.INBOX);
  const leitura = { preHandler: [requireRole(PAPEIS_DO_INBOX), flag] };
  const gestao = { preHandler: [requireRole(PAPEIS_QUE_GERENCIAM_RESPOSTAS), flag] };

  app.get('/atendimento/respostas-rapidas', leitura, async (req, reply) => {
    const filtro = listarRespostasQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarRespostasRapidas(leitorDaRequisicao(req), filtro));
  });

  app.post('/atendimento/respostas-rapidas', gestao, async (req, reply) => {
    const dados = criarRespostaBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarRespostaRapida(leitorDaRequisicao(req), dados),
      HTTP_STATUS.CREATED,
    );
  });

  app.patch('/atendimento/respostas-rapidas/:respostaId', gestao, async (req, reply) => {
    const { respostaId } = respostaParamSchema.parse(req.params);
    const mudanca = editarRespostaBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await editarRespostaRapida(leitorDaRequisicao(req), respostaId, mudanca),
    );
  });

  app.delete('/atendimento/respostas-rapidas/:respostaId', gestao, async (req, reply) => {
    const { respostaId } = respostaParamSchema.parse(req.params);

    return sendSuccess(reply, await apagarRespostaRapida(leitorDaRequisicao(req), respostaId));
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
