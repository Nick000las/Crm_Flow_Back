/**
 * @file CONTROLLER: e-mail do lead (M6.4) — os e-mails e o envio (quem vê a pessoa e o campo
 * e-mail), a triagem e o endereço da empresa (só o DONO), e o webhook do provedor que recebe.
 */
import { requireRole } from '#core/auth/rbac.js';
import { ROTA_BLOQUEADA_NA_IMPERSONACAO } from '#core/impersonacao/constants.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { sendError, sendSuccess } from '#shared/http/response.js';

import { CRM_FEATURES } from '../constants.js';
import {
  anexoIdParamSchema,
  emailIdParamSchema,
  enviarEmailBodySchema,
  listarEmailsQuerySchema,
  salvarEnderecoBodySchema,
  vincularEmailBodySchema,
} from '../schemas/emails.schema.js';
import { leadIdParamSchema } from '../schemas/leads.schema.js';
import {
  descartarEmail,
  enviarEmailAoLead,
  linkDoAnexo,
  listarEmails,
  listarEmailsDaTriagem,
  obterConfiguracaoDeEmail,
  trocarEnderecoDeEmail,
  vincularEmail,
} from '../services/emails.service.js';
import { receberAvisoDeEmail } from '../services/emails-entrada.service.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarRotasEmails(app) {
  const comEmail = exigirFeature(CRM_FEATURES.EMAIL);
  const leitura = {
    preHandler: [requireRole([ROLES.DONO, ROLES.OPERADOR, ROLES.MASTER]), comEmail],
  };
  // O suporte (impersonação) não escreve ao cliente nem mexe na triagem em nome da empresa.
  const envio = {
    preHandler: [requireRole([ROLES.DONO, ROLES.OPERADOR]), comEmail],
    config: ROTA_BLOQUEADA_NA_IMPERSONACAO,
  };
  const soDono = {
    preHandler: [requireRole([ROLES.DONO]), comEmail],
    config: ROTA_BLOQUEADA_NA_IMPERSONACAO,
  };

  // Sob `/crm/leads/:id/...`: o `visibilidade.hook.js` já aplica D4.
  app.get('/crm/leads/:id/emails', leitura, async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const { id: leadId } = leadIdParamSchema.parse(req.params);
    const pagina = listarEmailsQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarEmails(tenantId, leadId, pagina, { papel: role }));
  });

  app.post('/crm/leads/:id/emails', envio, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { id: leadId } = leadIdParamSchema.parse(req.params);
    const { criado, email } = await enviarEmailAoLead(
      tenantId,
      leadId,
      enviarEmailBodySchema.parse(req.body),
      { usuarioId: userId, papel: role, config: app.config },
    );

    return sendSuccess(reply, email, criado ? HTTP_STATUS.CREATED : HTTP_STATUS.OK);
  });

  app.get('/crm/emails/anexos/:anexoId', leitura, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { anexoId } = anexoIdParamSchema.parse(req.params);

    return sendSuccess(
      reply,
      await linkDoAnexo({ tenantId, usuarioId: userId, papel: role }, anexoId),
    );
  });

  app.get('/crm/emails/triagem', soDono, async (req, reply) =>
    sendSuccess(
      reply,
      await listarEmailsDaTriagem(
        req.tenantContext.tenantId,
        listarEmailsQuerySchema.parse(req.query),
      ),
    ),
  );

  app.post('/crm/emails/triagem/:id/vincular', soDono, async (req, reply) => {
    const { id } = emailIdParamSchema.parse(req.params);
    const { leadId } = vincularEmailBodySchema.parse(req.body);

    return sendSuccess(reply, await vincularEmail(req.tenantContext.tenantId, id, leadId));
  });

  app.delete('/crm/emails/triagem/:id', soDono, async (req, reply) => {
    const { id } = emailIdParamSchema.parse(req.params);

    return sendSuccess(reply, await descartarEmail(req.tenantContext.tenantId, id));
  });

  app.get('/crm/configuracoes/email', leitura, async (req, reply) =>
    sendSuccess(reply, await obterConfiguracaoDeEmail(req.tenantContext.tenantId, app.config)),
  );

  app.put('/crm/configuracoes/email', soDono, async (req, reply) => {
    const { endereco } = salvarEnderecoBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await trocarEnderecoDeEmail(req.tenantContext.tenantId, endereco, app.config),
    );
  });
}

/**
 * `POST /webhooks/crm/email`: o provedor avisa que chegou e-mail. O app já entrega o corpo cru e
 * limita por IP (`#api/app.js`, `registrarWebhooks`).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarWebhookDeEmail(app) {
  app.post('/email', async (req, reply) => {
    const segredo = app.config?.RESEND_WEBHOOK_SECRET;

    if (!segredo) {
      return sendError(reply, {
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
        message: 'Webhook não configurado neste servidor',
      });
    }

    return sendSuccess(
      reply,
      await receberAvisoDeEmail({ corpo: req.body, cabecalhos: req.headers, segredo }),
    );
  });
}
