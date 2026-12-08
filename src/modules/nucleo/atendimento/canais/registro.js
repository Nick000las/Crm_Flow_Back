/** @file Rotas da pasta canais do atendimento (Sprint 1). Ligado por `atendimento/index.js`. */
import { registrarRotasDeCanais } from '../controllers/canais.controller.js';
import { registrarWebhookDoWhatsapp } from '../controllers/webhook.controller.js';

/**
 * Rotas autenticadas dos canais: o cadastro de canais do WhatsApp.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarCanais(app) {
  registrarRotasDeCanais(app);
}

/**
 * Entrada dos canais sem login: o webhook do WhatsApp (C8). Vai no `registerWebhooks` do módulo,
 * nunca junto das rotas autenticadas: é o escopo que entrega o corpo cru.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarWebhooksDeCanais(app) {
  registrarWebhookDoWhatsapp(app);
}
