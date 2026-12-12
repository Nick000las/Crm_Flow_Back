/**
 * @file CONTROLLER: Configurações → catálogo de produtos e serviços (CAT-01). HTTP fino. Atrás
 * da flag `crm.catalogo`. Leitura para qualquer papel; escrita só DONO/MASTER, papel conferido
 * antes da flag.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { CRM_FEATURES, PAPEIS_GESTAO } from '../constants.js';
import {
  criarItemBodySchema,
  editarItemBodySchema,
  itemIdParamSchema,
  listarItensQuerySchema,
} from '../schemas/catalogo.schema.js';
import {
  criarItem,
  editarItem,
  excluirItem,
  listarItens,
  obterItem,
} from '../services/catalogo.service.js';
import { registrarRotasCatalogoEstruturado } from './catalogo-estruturado.controller.js';

/**
 * CONTROLLER: catálogo de produtos e serviços (CAT-01). Atrás da flag `crm.catalogo`.
 *
 * - `GET /crm/catalogo?busca=&ativo=&limite=`: `{ itens: [{ id, nome, descricao, preco:
 *   { centavos, aPartirDe } | null, ativo, criadoEm, atualizadoEm }], truncado }`. Qualquer papel.
 * - `GET /crm/catalogo/:id`: um item. Qualquer papel.
 * - `POST`, `PATCH /:id` e `DELETE /:id`: só DONO/MASTER. Desativar é `PATCH { ativo: false }`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasCatalogo(app) {
  const comFlag = exigirFeature(CRM_FEATURES.CATALOGO);
  const apenasGestao = { preHandler: [requireRole(PAPEIS_GESTAO), comFlag] };

  app.get('/crm/catalogo', { preHandler: [comFlag] }, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const filtro = listarItensQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarItens(tenantId, filtro));
  });

  app.get('/crm/catalogo/:id', { preHandler: [comFlag] }, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = itemIdParamSchema.parse(req.params);

    return sendSuccess(reply, await obterItem(tenantId, id));
  });

  app.post('/crm/catalogo', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = criarItemBodySchema.parse(req.body);

    return sendSuccess(reply, await criarItem(tenantId, body), HTTP_STATUS.CREATED);
  });

  app.patch('/crm/catalogo/:id', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = itemIdParamSchema.parse(req.params);
    const body = editarItemBodySchema.parse(req.body);

    return sendSuccess(reply, await editarItem(tenantId, id, body));
  });

  app.delete('/crm/catalogo/:id', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = itemIdParamSchema.parse(req.params);

    return sendSuccess(reply, await excluirItem(tenantId, id));
  });

  // S2-AJ02: o catálogo estruturado (composição, preço especial, prazo, importação).
  registrarRotasCatalogoEstruturado(app);
}
