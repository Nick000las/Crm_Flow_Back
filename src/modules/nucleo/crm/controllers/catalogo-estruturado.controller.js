/**
 * @file CONTROLLER: catálogo estruturado (S2-AJ02), a tela "Catálogo" do Atendimento. HTTP fino,
 * atrás da flag `crm.catalogo`. Leitura para qualquer papel; escrita, auditoria e importação só
 * DONO/MASTER, papel conferido antes da flag (mesma regra do CAT-01).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { CRM_FEATURES, LIMITES_CATALOGO_ESTRUTURADO, PAPEIS_GESTAO } from '../constants.js';
import {
  importacaoBodySchema,
  itemEstruturadoIdSchema,
  itemEstruturadoSchema,
  listarEstruturadosQuerySchema,
  salvarItemEstruturadoSchema,
} from '../schemas/catalogo-estruturado.schema.js';
import {
  auditoriaDoItem,
  criarItemEstruturado,
  exportarCatalogo,
  importarCatalogo,
  listarItensEstruturadosDaTela,
  mudarArquivamento,
  obterItemEstruturado,
  previaDaImportacao,
  salvarItemEstruturado,
} from '../services/catalogo-estruturado.service.js';

const BASE = '/crm/catalogo/itens';
const IMPORTACAO = '/crm/catalogo/importacao';

/** @param {import('fastify').FastifyRequest} req */
const quem = (req) => ({
  tenantId: req.tenantContext.tenantId,
  usuarioId: req.tenantContext.userId ?? null,
});

/**
 * CONTROLLER (contrato em docs/produto/crm-catalogo.md, seção "Catálogo estruturado"):
 *
 * - `GET /crm/catalogo/itens?busca=&tipo=&categoria=&estado=&limite=`: qualquer papel.
 * - `GET /crm/catalogo/itens/:id`: qualquer papel.
 * - `POST /crm/catalogo/itens`, `PUT /crm/catalogo/itens/:id` (com `versao`),
 *   `POST /crm/catalogo/itens/:id/arquivar` e `/desarquivar`: DONO/MASTER.
 * - `GET /crm/catalogo/itens/:id/auditoria`: DONO/MASTER.
 * - `POST /crm/catalogo/importacao/previa` e `POST /crm/catalogo/importacao` (`{ texto }`):
 *   DONO/MASTER. A importação é tudo ou nada.
 * - `GET /crm/catalogo/exportacao`: qualquer papel, `{ nomeDoArquivo, conteudo }` (CSV).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasCatalogoEstruturado(app) {
  const comFlag = exigirFeature(CRM_FEATURES.CATALOGO);
  const leitura = { preHandler: [comFlag] };
  const gestao = { preHandler: [requireRole(PAPEIS_GESTAO), comFlag] };
  const importacao = {
    ...gestao,
    bodyLimit: LIMITES_CATALOGO_ESTRUTURADO.CORPO_DA_IMPORTACAO_BYTES,
  };

  app.get(BASE, leitura, async (req, reply) => {
    const filtro = listarEstruturadosQuerySchema.parse(req.query);

    return sendSuccess(
      reply,
      await listarItensEstruturadosDaTela(req.tenantContext.tenantId, filtro),
    );
  });

  app.get(`${BASE}/:id`, leitura, async (req, reply) => {
    const { id } = itemEstruturadoIdSchema.parse(req.params);

    return sendSuccess(reply, await obterItemEstruturado(req.tenantContext.tenantId, id));
  });

  app.post(BASE, gestao, async (req, reply) => {
    const corpo = itemEstruturadoSchema.parse(req.body);

    return sendSuccess(reply, await criarItemEstruturado(quem(req), corpo), HTTP_STATUS.CREATED);
  });

  app.put(`${BASE}/:id`, gestao, async (req, reply) => {
    const { id } = itemEstruturadoIdSchema.parse(req.params);
    const corpo = salvarItemEstruturadoSchema.parse(req.body);

    return sendSuccess(reply, await salvarItemEstruturado(quem(req), id, corpo));
  });

  app.post(`${BASE}/:id/arquivar`, gestao, async (req, reply) => {
    const { id } = itemEstruturadoIdSchema.parse(req.params);

    return sendSuccess(reply, await mudarArquivamento(quem(req), id, true));
  });

  app.post(`${BASE}/:id/desarquivar`, gestao, async (req, reply) => {
    const { id } = itemEstruturadoIdSchema.parse(req.params);

    return sendSuccess(reply, await mudarArquivamento(quem(req), id, false));
  });

  app.get(`${BASE}/:id/auditoria`, gestao, async (req, reply) => {
    const { id } = itemEstruturadoIdSchema.parse(req.params);

    return sendSuccess(reply, await auditoriaDoItem(req.tenantContext.tenantId, id));
  });

  app.post(`${IMPORTACAO}/previa`, importacao, async (req, reply) => {
    const { texto } = importacaoBodySchema.parse(req.body);

    return sendSuccess(reply, await previaDaImportacao(req.tenantContext.tenantId, texto));
  });

  app.post(IMPORTACAO, importacao, async (req, reply) => {
    const { texto } = importacaoBodySchema.parse(req.body);

    return sendSuccess(reply, await importarCatalogo(quem(req), texto));
  });

  app.get('/crm/catalogo/exportacao', leitura, async (req, reply) =>
    sendSuccess(reply, await exportarCatalogo(req.tenantContext.tenantId)),
  );
}
