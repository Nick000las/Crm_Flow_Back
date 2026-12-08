/**
 * @file Controller HTTP do envio de template pelo inbox (S1-F04, INB-12).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DO_ENVIO } from '../constants.js';
import { motivoDoErro } from '../motivo-do-erro.js';
import { conversaDoEnvioParamSchema } from '../schemas/envio.schema.js';
import {
  envioDeTemplateBodySchema,
  templateDaConversaParamSchema,
} from '../schemas/envio-template.schema.js';
import {
  enviarTemplatePeloInbox,
  listarTemplatesDaConversa,
  previaDoTemplate,
} from '../services/envio-template.service.js';

/**
 * CONTROLLER: HTTP fino. Mesmo acesso do envio de mensagens: DONO e OPERADOR (MASTER e BOT: 403),
 * com a flag `atendimento.inbox`.
 *
 * - `GET /atendimento/conversas/:conversaId/templates`: aprovados do canal da conversa.
 * - `GET .../templates/:templateId/previa`: valores do CRM e o que falta digitar.
 * - `POST .../templates/:templateId/enviar`: envia (201, como o envio de mensagem).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeEnvioDeTemplate(app) {
  const opcoes = {
    preHandler: [requireRole(PAPEIS_DO_ENVIO), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };
  const url = '/atendimento/conversas/:conversaId/templates';
  /** @param {import('fastify').FastifyRequest} req */
  const atorDo = (req) => {
    const { tenantId, userId, role } = req.tenantContext;

    return { tenantId, usuarioId: userId, papel: role };
  };

  app.get(url, opcoes, async (req, reply) => {
    const { conversaId } = conversaDoEnvioParamSchema.parse(req.params);

    return sendSuccess(reply, await listarTemplatesDaConversa(atorDo(req), conversaId));
  });

  app.get(`${url}/:templateId/previa`, opcoes, async (req, reply) => {
    const params = templateDaConversaParamSchema.parse(req.params);

    return sendSuccess(reply, await previaDoTemplate(atorDo(req), params));
  });

  app.post(`${url}/:templateId/enviar`, opcoes, async (req, reply) => {
    const params = templateDaConversaParamSchema.parse(req.params);
    const valores = envioDeTemplateBodySchema.parse(req.body ?? {});
    const resultado = await enviarTemplatePeloInbox(atorDo(req), { ...params, ...valores });

    return sendSuccess(
      reply,
      { ...resultado, erroMotivo: motivoDoErro(resultado.erroCodigo) },
      HTTP_STATUS.CREATED,
    );
  });
}
