/**
 * @file CONTROLLER: Configurações → Pipelines (M2.5, F6). HTTP fino. Leitura liberada a
 * qualquer papel do tenant, como em Listas: a aba Oportunidades da ficha precisa dos pipelines
 * e dos status. Escrita só DONO/MASTER.
 */
import { requireRole } from '#core/auth/rbac.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_GESTAO } from '../constants.js';
import {
  atualizarOpcaoBodySchema,
  criarOpcaoBodySchema,
  reordenarListaBodySchema,
} from '../schemas/listas.schema.js';
import {
  atualizarPipelineBodySchema,
  criarPipelineBodySchema,
  moverNegociosBodySchema,
  pipelineParamSchema,
  statusParamSchema,
} from '../schemas/pipelines.schema.js';
import { moverNegociosDaEtapa } from '../services/mover-negocios.service.js';
import {
  atualizarPipeline,
  atualizarStatus,
  criarPipeline,
  criarStatus,
  duplicarPipeline,
  excluirPipeline,
  excluirStatus,
  listarModelosDeFunil,
  listarPipelines,
  reordenarStatus,
} from '../services/pipelines.service.js';

/**
 * CONTROLLER: Configurações → Pipelines (M2.5, F6). HTTP fino.
 *
 * Leitura liberada a qualquer papel do tenant, como em Listas: a aba
 * Oportunidades da ficha precisa dos pipelines e dos status. Escrita só
 * DONO/MASTER.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasPipelines(app) {
  const apenasGestao = { preHandler: requireRole(PAPEIS_GESTAO) };

  // Antes das rotas com `:id`: o caminho fixo `modelos` nunca é lido como id de funil.
  app.get('/crm/configuracoes/pipelines/modelos', async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await listarModelosDeFunil(tenantId));
  });

  app.get('/crm/configuracoes/pipelines', async (req, reply) => {
    const { tenantId, role } = req.tenantContext;

    return sendSuccess(reply, await listarPipelines(tenantId, { papel: role }));
  });

  app.post('/crm/configuracoes/pipelines', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const dados = criarPipelineBodySchema.parse(req.body);

    return sendSuccess(reply, await criarPipeline(tenantId, dados), HTTP_STATUS.CREATED);
  });

  app.put('/crm/configuracoes/pipelines/:id', apenasGestao, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { id } = pipelineParamSchema.parse(req.params);
    const mudancas = atualizarPipelineBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await atualizarPipeline(tenantId, id, mudancas, { usuarioId: userId, papel: role }),
    );
  });

  // Duplica o funil (S2-018): etapas, automação e visibilidade; não leva regras de campo nem layout.
  app.post('/crm/configuracoes/pipelines/:id/duplicar', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = pipelineParamSchema.parse(req.params);

    return sendSuccess(reply, await duplicarPipeline(tenantId, id), HTTP_STATUS.CREATED);
  });

  app.delete('/crm/configuracoes/pipelines/:id', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = pipelineParamSchema.parse(req.params);

    return sendSuccess(reply, await excluirPipeline(tenantId, id));
  });

  app.post('/crm/configuracoes/pipelines/:id/status', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = pipelineParamSchema.parse(req.params);
    const dados = criarOpcaoBodySchema.parse(req.body);

    return sendSuccess(reply, await criarStatus(tenantId, id, dados), HTTP_STATUS.CREATED);
  });

  app.put('/crm/configuracoes/pipelines/:id/status/ordem', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = pipelineParamSchema.parse(req.params);
    const { ids } = reordenarListaBodySchema.parse(req.body);

    return sendSuccess(reply, await reordenarStatus(tenantId, id, ids));
  });

  app.put('/crm/configuracoes/pipelines/:id/status/:opcaoId', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id, opcaoId } = statusParamSchema.parse(req.params);
    const mudancas = atualizarOpcaoBodySchema.parse(req.body);

    return sendSuccess(reply, await atualizarStatus(tenantId, id, opcaoId, mudancas));
  });

  // "Mover negócios para…" do editor de funil: só as ativas; relatório por oportunidade.
  app.post(
    '/crm/configuracoes/pipelines/:id/status/:opcaoId/mover-negocios',
    apenasGestao,
    async (req, reply) => {
      const { tenantId, userId, role } = req.tenantContext;
      const { id, opcaoId } = statusParamSchema.parse(req.params);
      const { destinoOpcaoId, campos } = moverNegociosBodySchema.parse(req.body);
      const resultado = await moverNegociosDaEtapa(
        tenantId,
        { pipelineId: id, opcaoId, destinoOpcaoId, campos },
        userId,
        { papel: role },
      );

      return sendSuccess(reply, resultado);
    },
  );

  app.delete(
    '/crm/configuracoes/pipelines/:id/status/:opcaoId',
    apenasGestao,
    async (req, reply) => {
      const { tenantId } = req.tenantContext;
      const { id, opcaoId } = statusParamSchema.parse(req.params);

      return sendSuccess(reply, await excluirStatus(tenantId, id, opcaoId));
    },
  );
}
