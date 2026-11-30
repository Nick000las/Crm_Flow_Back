import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from './constants.js';
import { registrarRotasDeCanais } from './controllers/canais.controller.js';
import {
  registrarRotasAdminDeUsoIA,
  registrarRotasDeUsoIA,
} from './controllers/uso-ia.controller.js';
import { registrarWebhookDoWhatsapp } from './controllers/webhook.controller.js';
import { autorizarArquivo } from './services/arquivos.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';

/**
 * Atendimento (S0-09): conversas e mensagens do canal WhatsApp. Tem as tabelas
 * (0070 a 0072), as flags, a reconciliação, o gancho de leitura da mídia (C5,
 * B5) e o webhook do WhatsApp (C8, B6), que só enfileira: o processamento é
 * do `src/workers/atendimento.worker.js`. O uso de IA (C6, B7, migration 0073)
 * tem a medição, o teto mensal e as rotas de gestão e de MASTER. Consumidores
 * de evento vêm nos marcos seguintes.
 *
 * @type {import('#core/types/module.js').Module}
 */
export const atendimentoModule = {
  key: MODULO_ATENDIMENTO,
  name: 'Atendimento',
  featureFlags: Object.values(ATENDIMENTO_FEATURES),
  reconciliar: reconciliarTenant,
  // Quem lê a mídia da conversa (`#core/armazenamento`, `urlAssinada`).
  autorizarArquivo,
  // Autenticação e módulo contratado já são aplicados por `#api/app.js` a todo
  // módulo, antes destas rotas. O cadastro de canais é DONO/MASTER e exige a
  // flag `atendimento.canal_whatsapp`; o uso de IA, a `atendimento.ia`.
  async registerRoutes(app) {
    registrarRotasDeCanais(app);
    registrarRotasDeUsoIA(app);
  },
  // Rotas da equipe da plataforma (MASTER), sob `/admin`: uso de IA e teto.
  async registerAdminRoutes(app) {
    registrarRotasAdminDeUsoIA(app);
  },
  // Sem login: a Meta se prova pela assinatura (`/webhooks/atendimento/whatsapp`).
  async registerWebhooks(app) {
    registrarWebhookDoWhatsapp(app);
  },
};
