/**
 * @file Controller HTTP das automações (S2-F01, C15 v1): os gatilhos de etapa na tela do funil e
 * o histórico com a aprovação das ações em "Pede minha aprovação". Só DONO grava e aprova; DONO,
 * MASTER e OPERADOR leem (o OPERADOR vê e sugere).
 */
import { requireRole } from '#core/auth/rbac.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS } from '../constants.js';
import {
  execucaoParamsSchema,
  listarExecucoesQuerySchema,
  pipelineParamsSchema,
  salvarGatilhosDoFunilBodySchema,
} from '../schemas/gatilhos.schema.js';
import { obterGatilhos, salvarGatilhosDoFunil } from '../services/configuracao.service.js';
import { aprovarExecucao, descartarExecucao, listarExecucoes } from '../services/motor.service.js';

/** @param {import('fastify').FastifyRequest} req */
function atorDa(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, usuarioId: userId, papel: role, origem: /** @type {const} */ ('usuario') };
}

/**
 * - `GET /automacoes/gatilhos?pipelineId=`: os gatilhos, o limite por pessoa, a versão e as opções.
 * - `PUT /automacoes/funis/:pipelineId/gatilhos` `{ gatilhos, mensagensPorPessoaPorDia?, versaoAtual? }`.
 * - `GET /automacoes/execucoes?pipelineId=&estado=&limite=`: o histórico (auditoria).
 * - `POST /automacoes/execucoes/:id/aprovar` e `/descartar`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasAutomacoes(app) {
  const leitura = { preHandler: [requireRole([...PAPEIS.LER])] };
  const escrita = { preHandler: [requireRole([...PAPEIS.GRAVAR])] };

  app.get('/automacoes/gatilhos', leitura, async (req, reply) => {
    const { pipelineId } = pipelineParamsSchema.partial().parse(req.query ?? {});

    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await obterGatilhos(req.tenantContext.tenantId, { pipelineId }));
  });

  app.put('/automacoes/funis/:pipelineId/gatilhos', escrita, async (req, reply) => {
    const { pipelineId } = pipelineParamsSchema.parse(req.params);
    const corpo = salvarGatilhosDoFunilBodySchema.parse(req.body);
    const salvo = await salvarGatilhosDoFunil(atorDa(req), pipelineId, corpo);

    // Só ids e a versão: o texto das ações é configuração do negócio do cliente.
    req.log.info({ pipelineId, versao: salvo.versao }, 'Gatilhos de etapa salvos');

    return sendSuccess(reply, salvo);
  });

  app.get('/automacoes/execucoes', leitura, async (req, reply) => {
    const consulta = listarExecucoesQuerySchema.parse(req.query ?? {});

    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await listarExecucoes(req.tenantContext.tenantId, consulta));
  });

  app.post('/automacoes/execucoes/:id/aprovar', escrita, async (req, reply) => {
    const { id } = execucaoParamsSchema.parse(req.params);

    return sendSuccess(reply, await aprovarExecucao(atorDa(req), id));
  });

  app.post('/automacoes/execucoes/:id/descartar', escrita, async (req, reply) => {
    const { id } = execucaoParamsSchema.parse(req.params);

    return sendSuccess(reply, await descartarExecucao(atorDa(req), id));
  });
}
