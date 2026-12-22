/**
 * @file Rotas da comissão (M7.4): profissionais, especialidades e convênios, e as comissões
 * geradas. Só o DONO. A regra é das rotas `/regras` do core (tipo `financeiro.comissao`).
 */
import { requireRole } from '#core/auth/rbac.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DO_FINANCEIRO } from '../constants.js';
import {
  criarClassificacaoBodySchema,
  criarProfissionalBodySchema,
  editarClassificacaoBodySchema,
  editarProfissionalBodySchema,
  listarClassificacoesQuerySchema,
  listarComissoesQuerySchema,
  listarProfissionaisQuerySchema,
  resolverComissaoBodySchema,
} from '../schemas/comissao.schema.js';
import { idParamSchema } from '../schemas/financeiro.schema.js';
import * as comissao from '../services/comissao.service.js';

/**
 * CONTROLLER: `GET|POST /financeiro/profissionais`, `PATCH /financeiro/profissionais/:id`,
 * `GET|POST /financeiro/classificacoes`, `PATCH /financeiro/classificacoes/:id`,
 * `GET /financeiro/comissoes` e `POST /financeiro/comissoes/:id/resolver`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeComissao(app) {
  const opcoes = { preHandler: [requireRole(PAPEIS_DO_FINANCEIRO)] };
  /** @param {import('fastify').FastifyRequest} req */
  const tenant = (req) => req.tenantContext.tenantId;

  app.get('/financeiro/profissionais', opcoes, async (req, reply) => {
    const filtro = listarProfissionaisQuerySchema.parse(req.query);

    return sendSuccess(reply, await comissao.listarProfissionais(tenant(req), filtro));
  });

  app.post('/financeiro/profissionais', opcoes, async (req, reply) => {
    const corpo = criarProfissionalBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await comissao.criarProfissional(tenant(req), corpo),
      HTTP_STATUS.CREATED,
    );
  });

  app.patch('/financeiro/profissionais/:id', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const corpo = editarProfissionalBodySchema.parse(req.body);

    return sendSuccess(reply, await comissao.editarProfissional(tenant(req), id, corpo));
  });

  app.get('/financeiro/classificacoes', opcoes, async (req, reply) => {
    const filtro = listarClassificacoesQuerySchema.parse(req.query);

    return sendSuccess(reply, await comissao.listarClassificacoes(tenant(req), filtro));
  });

  app.post('/financeiro/classificacoes', opcoes, async (req, reply) => {
    const corpo = criarClassificacaoBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await comissao.criarClassificacao(tenant(req), corpo),
      HTTP_STATUS.CREATED,
    );
  });

  app.patch('/financeiro/classificacoes/:id', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const corpo = editarClassificacaoBodySchema.parse(req.body);

    return sendSuccess(reply, await comissao.editarClassificacao(tenant(req), id, corpo));
  });

  app.get('/financeiro/comissoes', opcoes, async (req, reply) => {
    const filtro = listarComissoesQuerySchema.parse(req.query);

    return sendSuccess(reply, await comissao.listarComissoes(tenant(req), filtro));
  });

  app.post('/financeiro/comissoes/:id/resolver', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const corpo = resolverComissaoBodySchema.parse(req.body ?? {});
    const { tenantId, userId, role } = req.tenantContext;

    return sendSuccess(
      reply,
      await comissao.resolverComissao({ tenantId, userId, role }, id, corpo),
    );
  });
}
