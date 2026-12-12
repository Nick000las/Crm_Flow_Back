/**
 * @file Definição e registro público do módulo de atendimento (rotas, webhooks, reconcile e anonimização).
 */
import { registrarBot } from './bot/registro.js';
import { registrarCanais, registrarWebhooksDeCanais } from './canais/registro.js';
import { registrarConfiguracao } from './configuracao/registro.js';
import { registrarConhecimento } from './conhecimento/registro.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from './constants.js';
import {
  registrarRotasAdminDeUsoIA,
  registrarRotasDeUsoIA,
} from './controllers/uso-ia.controller.js';
import { registrarEnvio } from './envio/registro.js';
import { registrarInbox, registrarTempoRealDoInbox } from './inbox/registro.js';
import { apiPublicaDoAtendimento } from './public-api.js';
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
 * As rotas de cada pasta entram pelo `registro.js` dela. O uso de IA e os ganchos
 * (`reconciliar`, `autorizarArquivo`, `anonimizarTitular`) são código da raiz do
 * módulo, sem pasta dona: continuam importados direto aqui.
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
  // O que o core e outros módulos podem chamar (hoje: os sinais do guia, M3).
  apiPublica: apiPublicaDoAtendimento,
  // Autenticação e módulo contratado já são aplicados por `#api/app.js` a todo
  // módulo, antes destas rotas. O cadastro de canais é DONO/MASTER e exige a
  // flag `atendimento.canal_whatsapp`; o uso de IA, a `atendimento.ia`. O
  // socket `/atendimento` (C12) faz a própria checagem na conexão.
  async registerRoutes(app) {
    registrarTempoRealDoInbox(app);
    registrarCanais(app);
    registrarRotasDeUsoIA(app);
    registrarInbox(app);
    registrarTemplates(app);
    registrarConfiguracao(app);
    registrarConhecimento(app);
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
    registrarWebhooksDeCanais(app);
  },
};
