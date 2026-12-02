/**
 * @file Controller HTTP para verificação e recebimento de webhooks do WhatsApp.
 */
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { sendError, sendSuccess } from '#shared/http/response.js';

import { WEBHOOK_WHATSAPP } from '../constants.js';
import {
  desafioDaVerificacao,
  encerrarFilasDoAtendimento,
  receberNotificacao,
} from '../services/webhook.service.js';

/**
 * Webhook do WhatsApp (C8): `GET` e `POST /webhooks/atendimento/whatsapp`. O
 * app já entrega o corpo cru (Buffer), põe limite por IP e tira a query da
 * URL do log (`#api/app.js`, `registrarWebhooks`). Segredos do ambiente:
 * `WHATSAPP_VERIFY_TOKEN` (GET) e `WHATSAPP_APP_SECRET` (POST).
 */

/** O aviso de segredo ausente sai uma vez por processo, não a cada chamada. */
let avisouSemSegredo = false;

/** @param {import('fastify').FastifyInstance} app */
export function registrarWebhookDoWhatsapp(app) {
  // Verificação da Meta ao assinar o webhook: ecoa o `hub.challenge`.
  app.get(WEBHOOK_WHATSAPP.ROTA, async (request, reply) => {
    const desafio = desafioDaVerificacao(
      /** @type {Record<string, unknown>} */ (request.query),
      app.config?.WHATSAPP_VERIFY_TOKEN,
    );

    if (desafio === null) {
      return sendError(reply, {
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
        message: 'Verificação recusada',
      });
    }

    return reply.code(HTTP_STATUS.OK).type('text/plain; charset=utf-8').send(desafio);
  });

  // Notificação: confere a assinatura, enfileira e responde logo.
  app.post(WEBHOOK_WHATSAPP.ROTA, async (request, reply) => {
    const segredo = app.config?.WHATSAPP_APP_SECRET;

    if (!segredo) {
      if (!avisouSemSegredo) {
        avisouSemSegredo = true;
        request.log.error('Webhook do WhatsApp sem WHATSAPP_APP_SECRET: respondendo 503');
      }

      return sendError(reply, {
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
        message: 'Webhook não configurado neste servidor',
      });
    }

    const resultado = await receberNotificacao({
      corpo: request.body,
      assinatura: request.headers[WEBHOOK_WHATSAPP.CABECALHO_ASSINATURA],
      segredo,
    });

    return sendSuccess(reply, resultado);
  });

  app.addHook('onClose', async () => encerrarFilasDoAtendimento());
}
