/**
 * @file Controller HTTP dos templates do WhatsApp (S1-F01): cadastro, edição de rascunho, exclusão e envio à Meta.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DOS_TEMPLATES } from '../constants.js';
import {
  atualizarTemplateBodySchema,
  criarTemplateBodySchema,
  listarTemplatesQuerySchema,
  templateIdParamSchema,
} from '../schemas/templates.schema.js';
import { listarCamposDoTemplate } from '../services/campos.service.js';
import {
  criarRascunho,
  editarRascunho,
  enviarParaAprovacao,
  excluirRascunhoDoTenant,
  lerTemplate,
  listarTemplatesDoTenant,
} from '../services/templates.service.js';

/**
 * CONTROLLER: templates do WhatsApp. HTTP fino. DONO e MASTER (papel conferido antes da flag) e
 * só com `atendimento.canal_whatsapp`, a mesma do cadastro de canais.
 *
 * - `GET /atendimento/templates` (`?canalId`, `?estado`): lista.
 * - `GET /atendimento/templates/campos`: campos do CRM que podem virar variável (S1-F03).
 * - `GET /atendimento/templates/:id`: lê.
 * - `POST /atendimento/templates`: cria rascunho (201).
 * - `PUT /atendimento/templates/:id`: edita rascunho ou rejeitado.
 * - `DELETE /atendimento/templates/:id`: exclui rascunho.
 * - `POST /atendimento/templates/:id/enviar`: envia para aprovação da Meta.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeTemplates(app) {
  const opcoes = {
    preHandler: [
      requireRole(PAPEIS_DOS_TEMPLATES),
      exigirFeature(ATENDIMENTO_FEATURES.CANAL_WHATSAPP),
    ],
  };
  const url = '/atendimento/templates';

  app.get(url, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const filtros = listarTemplatesQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarTemplatesDoTenant(tenantId, filtros));
  });

  app.get(`${url}/campos`, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const campos = await listarCamposDoTemplate(tenantId);

    return sendSuccess(
      reply,
      campos.map(({ chave, rotulo, tipo }) => ({ chave, rotulo, tipo })),
    );
  });

  app.get(`${url}/:id`, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = templateIdParamSchema.parse(req.params);

    return sendSuccess(reply, await lerTemplate(tenantId, id));
  });

  app.post(url, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const corpo = criarTemplateBodySchema.parse(req.body);

    return sendSuccess(reply, await criarRascunho(tenantId, userId, corpo), HTTP_STATUS.CREATED);
  });

  app.put(`${url}/:id`, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = templateIdParamSchema.parse(req.params);
    const corpo = atualizarTemplateBodySchema.parse(req.body);

    return sendSuccess(reply, await editarRascunho(tenantId, id, corpo));
  });

  app.delete(`${url}/:id`, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = templateIdParamSchema.parse(req.params);

    return sendSuccess(reply, await excluirRascunhoDoTenant(tenantId, id));
  });

  app.post(`${url}/:id/enviar`, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = templateIdParamSchema.parse(req.params);

    return sendSuccess(reply, await enviarParaAprovacao(tenantId, id));
  });
}
