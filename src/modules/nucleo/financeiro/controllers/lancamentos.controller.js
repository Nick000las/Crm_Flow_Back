/**
 * @file Rotas dos lançamentos e do fluxo de caixa do financeiro (M7.1). Só o DONO.
 */
import { requireRole } from '#core/auth/rbac.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DO_FINANCEIRO } from '../constants.js';
import {
  criarLancamentoBodySchema,
  editarLancamentoBodySchema,
  escopoQuerySchema,
  fluxoQuerySchema,
  idParamSchema,
  listarLancamentosQuerySchema,
} from '../schemas/financeiro.schema.js';
import { obterFluxo } from '../services/fluxo.service.js';
import * as lancamentos from '../services/lancamentos.service.js';

/** @param {import('fastify').FastifyRequest} req */
const contexto = (req) => {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
};

/**
 * CONTROLLER: `GET|POST /financeiro/lancamentos`, `GET|PATCH|DELETE /financeiro/lancamentos/:id`,
 * `POST /financeiro/lancamentos/:id/restaurar` e `GET /financeiro/fluxo`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeLancamentos(app) {
  const opcoes = { preHandler: [requireRole(PAPEIS_DO_FINANCEIRO)] };

  app.post('/financeiro/lancamentos', opcoes, async (req, reply) => {
    const corpo = criarLancamentoBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await lancamentos.criarLancamento(contexto(req), corpo),
      HTTP_STATUS.CREATED,
    );
  });

  app.get('/financeiro/lancamentos', opcoes, async (req, reply) => {
    const filtro = listarLancamentosQuerySchema.parse(req.query);

    return sendSuccess(reply, await lancamentos.listarLancamentos(contexto(req), filtro));
  });

  app.get('/financeiro/lancamentos/:id', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await lancamentos.detalharLancamento(contexto(req), id));
  });

  app.patch('/financeiro/lancamentos/:id', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const corpo = editarLancamentoBodySchema.parse(req.body);

    return sendSuccess(reply, await lancamentos.editarLancamento(contexto(req), id, corpo));
  });

  app.delete('/financeiro/lancamentos/:id', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { escopo } = escopoQuerySchema.parse(req.query);

    return sendSuccess(reply, await lancamentos.excluirLancamento(contexto(req), id, escopo));
  });

  app.post('/financeiro/lancamentos/:id/restaurar', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await lancamentos.restaurarLancamento(contexto(req), id));
  });

  app.get('/financeiro/fluxo', opcoes, async (req, reply) => {
    const filtro = fluxoQuerySchema.parse(req.query);

    return sendSuccess(reply, await obterFluxo(contexto(req), filtro));
  });
}
