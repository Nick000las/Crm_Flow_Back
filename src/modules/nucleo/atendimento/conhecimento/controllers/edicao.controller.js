/**
 * @file Controller HTTP da edição da base de conhecimento (BC-01, BC-11): FAQ e dados fixos.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { dadoFixoBodySchema, faqBodySchema, itemParamSchema } from '../schemas/edicao.schema.js';
import {
  criarDadoFixo,
  criarItemDaFaq,
  editarDadoFixo,
  editarItemDaFaq,
  obterBaseParaEdicao,
  removerDadoFixo,
  removerItemDaFaq,
} from '../services/edicao.service.js';

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia`. HTTP fino; os limites e a invalidação do
 * cache do contexto estão no service.
 *
 * - `GET /atendimento/conhecimento`: FAQ (com inativas), dados fixos e limites.
 * - `POST|PUT|DELETE /atendimento/conhecimento/faq[/:id]`.
 * - `POST|PUT|DELETE /atendimento/conhecimento/dados-fixos[/:id]`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeEdicao(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const base = '/atendimento/conhecimento';

  app.get(base, opcoes, async (req, reply) =>
    sendSuccess(reply, await obterBaseParaEdicao(req.tenantContext.tenantId)),
  );

  app.post(`${base}/faq`, opcoes, async (req, reply) => {
    const dados = faqBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarItemDaFaq(req.tenantContext.tenantId, dados),
      HTTP_STATUS.CREATED,
    );
  });

  app.put(`${base}/faq/:id`, opcoes, async (req, reply) => {
    const { id } = itemParamSchema.parse(req.params);
    const dados = faqBodySchema.parse(req.body);

    return sendSuccess(reply, await editarItemDaFaq(req.tenantContext.tenantId, id, dados));
  });

  app.delete(`${base}/faq/:id`, opcoes, async (req, reply) => {
    const { id } = itemParamSchema.parse(req.params);

    await removerItemDaFaq(req.tenantContext.tenantId, id);

    return sendSuccess(reply, { id });
  });

  app.post(`${base}/dados-fixos`, opcoes, async (req, reply) => {
    const dados = dadoFixoBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarDadoFixo(req.tenantContext.tenantId, dados),
      HTTP_STATUS.CREATED,
    );
  });

  app.put(`${base}/dados-fixos/:id`, opcoes, async (req, reply) => {
    const { id } = itemParamSchema.parse(req.params);
    const dados = dadoFixoBodySchema.parse(req.body);

    return sendSuccess(reply, await editarDadoFixo(req.tenantContext.tenantId, id, dados));
  });

  app.delete(`${base}/dados-fixos/:id`, opcoes, async (req, reply) => {
    const { id } = itemParamSchema.parse(req.params);

    await removerDadoFixo(req.tenantContext.tenantId, id);

    return sendSuccess(reply, { id });
  });
}
