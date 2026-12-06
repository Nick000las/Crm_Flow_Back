/**
 * @file Definição e registro público do módulo de atendimento (rotas, webhooks, reconcile e anonimização).
 */
import { registrarBot } from './bot/registro.js';
import { registrarCanais } from './canais/registro.js';
import { registrarConfiguracao } from './configuracao/registro.js';
import { registrarConhecimento } from './conhecimento/registro.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from './constants.js';
import { registrarRotasDeCanais } from './controllers/canais.controller.js';
import {
  registrarRotasAdminDeUsoIA,
  registrarRotasDeUsoIA,
} from './controllers/uso-ia.controller.js';
import { registrarWebhookDoWhatsapp } from './controllers/webhook.controller.js';
import { registrarEnvio } from './envio/registro.js';
import { registrarSocketsAtendimento } from './inbox/controllers/tempo-real.controller.js';
import { registrarInbox } from './inbox/registro.js';
import { anonimizarTitular } from './services/anonimizacao.service.js';
import { autorizarArquivo } from './services/arquivos.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';
import { registrarTemplates } from './templates/registro.js';
import { registrarTransbordo } from './transbordo/registro.js';

/**
 * Atendimento (S0-09): conversas e mensagens do canal WhatsApp. Tem as tabelas
 * (0070 a 0072), as flags, a reconciliação, o gancho de leitura da mídia (C5,
 * B5) e o webhook do WhatsApp (C8, B6), que só enfileira: o processamento é
 * do `src/workers/atendimento.worker.js`. O uso de IA (C6, B7, migration 0073)
 * tem a medição, o teto mensal e as rotas de gestão e de MASTER. A
 * anonimização do titular (C4, B8) é o gancho `anonimizarTitular`.
 * Consumidores de evento vêm nos marcos seguintes.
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
  // C4 (B8): apaga conteúdo, mídia e identificação do contato da pessoa
  // anonimizada no CRM, chamado pelo job do core (`#core/anonimizacao`).
  anonimizarTitular,
  // Autenticação e módulo contratado já são aplicados por `#api/app.js` a todo
  // módulo, antes destas rotas. O cadastro de canais é DONO/MASTER e exige a
  // flag `atendimento.canal_whatsapp`; o uso de IA, a `atendimento.ia`. O
  // socket `/atendimento` (C12) faz a própria checagem na conexão.
  async registerRoutes(app) {
    registrarSocketsAtendimento(app);
    registrarRotasDeCanais(app);
    registrarRotasDeUsoIA(app);
    registrarInbox(app);
    registrarTemplates(app);
    registrarConfiguracao(app);
    registrarConhecimento(app);
    registrarCanais(app);
    registrarEnvio(app);
    registrarBot(app);
    registrarTransbordo(app);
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
