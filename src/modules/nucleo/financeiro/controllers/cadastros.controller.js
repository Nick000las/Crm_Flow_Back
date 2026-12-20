/**
 * @file Rotas dos cadastros do financeiro (M7.1): opções fixas, categorias e contas. Só o DONO.
 */
import { requireRole } from '#core/auth/rbac.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  AGRUPAMENTOS_DO_FLUXO,
  FORMAS_DE_PAGAMENTO,
  FREQUENCIAS,
  NATUREZAS,
  PAPEIS_DO_FINANCEIRO,
  TIPOS_DE_CATEGORIA,
} from '../constants.js';
import {
  criarCategoriaBodySchema,
  criarContaBodySchema,
  editarCategoriaBodySchema,
  editarContaBodySchema,
  idParamSchema,
  listarCategoriasQuerySchema,
} from '../schemas/financeiro.schema.js';
import * as cadastros from '../services/cadastros.service.js';

/**
 * CONTROLLER: `GET /financeiro/opcoes`, `GET|POST /financeiro/categorias`,
 * `PATCH /financeiro/categorias/:id`, `GET|POST /financeiro/contas`, `PATCH /financeiro/contas/:id`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeCadastros(app) {
  const opcoes = { preHandler: [requireRole(PAPEIS_DO_FINANCEIRO)] };

  app.get('/financeiro/opcoes', opcoes, async (_req, reply) =>
    sendSuccess(reply, {
      naturezas: Object.values(NATUREZAS),
      tiposDeCategoria: Object.values(TIPOS_DE_CATEGORIA),
      formasDePagamento: FORMAS_DE_PAGAMENTO,
      frequencias: Object.values(FREQUENCIAS),
      agrupamentos: Object.values(AGRUPAMENTOS_DO_FLUXO),
    }),
  );

  app.get('/financeiro/categorias', opcoes, async (req, reply) => {
    const filtro = listarCategoriasQuerySchema.parse(req.query);

    return sendSuccess(reply, await cadastros.listarCategorias(req.tenantContext.tenantId, filtro));
  });

  app.post('/financeiro/categorias', opcoes, async (req, reply) => {
    const corpo = criarCategoriaBodySchema.parse(req.body);
    const categoria = await cadastros.criarCategoria(req.tenantContext.tenantId, corpo);

    return sendSuccess(reply, categoria, HTTP_STATUS.CREATED);
  });

  app.patch('/financeiro/categorias/:id', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const corpo = editarCategoriaBodySchema.parse(req.body);

    return sendSuccess(reply, await cadastros.editarCategoria(req.tenantContext.tenantId, id, corpo));
  });

  app.get('/financeiro/contas', opcoes, async (req, reply) =>
    sendSuccess(reply, await cadastros.listarContas(req.tenantContext.tenantId)),
  );

  app.post('/financeiro/contas', opcoes, async (req, reply) => {
    const corpo = criarContaBodySchema.parse(req.body);
    const conta = await cadastros.criarConta(req.tenantContext.tenantId, corpo);

    return sendSuccess(reply, conta, HTTP_STATUS.CREATED);
  });

  app.patch('/financeiro/contas/:id', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const corpo = editarContaBodySchema.parse(req.body);

    return sendSuccess(reply, await cadastros.editarConta(req.tenantContext.tenantId, id, corpo));
  });
}
