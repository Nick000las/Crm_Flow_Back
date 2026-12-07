/**
 * @file Controller HTTP do vínculo manual da conversa (S1-E06): buscar pessoas e escolher a pessoa.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DO_INBOX, PAPEIS_QUE_AGEM_NO_INBOX } from '../constants.js';
import {
  buscarPessoasQuerySchema,
  conversaParamSchema,
  vincularPessoaBodySchema,
} from '../schemas/vinculo.schema.js';
import { buscarPessoasDaConversa, vincularPessoaAConversa } from '../services/vinculo.service.js';

/**
 * CONTROLLER: com a flag `atendimento.inbox`. O BOT não tem login e não passa aqui.
 *
 * - `GET /atendimento/conversas/:conversaId/pessoas-para-vinculo?busca=` ou `?ids=a,b`: a equipe
 *   (MASTER, DONO, OPERADOR);
 * - `PUT /atendimento/conversas/:conversaId/pessoa` com `{ pessoaId }`: DONO e OPERADOR (o
 *   MASTER só lê, S1-E05).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoVinculo(app) {
  const opcoes = {
    preHandler: [requireRole(PAPEIS_DO_INBOX), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.get('/atendimento/conversas/:conversaId/pessoas-para-vinculo', opcoes, async (req, reply) => {
    const leitor = leitorDaRequisicao(req);
    const { conversaId } = conversaParamSchema.parse(req.params);
    const filtro = buscarPessoasQuerySchema.parse(req.query);

    return sendSuccess(reply, await buscarPessoasDaConversa(leitor, conversaId, filtro));
  });

  const opcoesDeEscrita = {
    preHandler: [requireRole(PAPEIS_QUE_AGEM_NO_INBOX), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.put('/atendimento/conversas/:conversaId/pessoa', opcoesDeEscrita, async (req, reply) => {
    const leitor = leitorDaRequisicao(req);
    const { conversaId } = conversaParamSchema.parse(req.params);
    const { pessoaId } = vincularPessoaBodySchema.parse(req.body);

    return sendSuccess(reply, await vincularPessoaAConversa(leitor, conversaId, pessoaId));
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
