/**
 * @file Registra o módulo `automacoes` (S2-F01, C15 v1): gatilhos por etapa do funil ("quando o
 * negócio entra na etapa, criar tarefa e enviar template"), configurados na tela do funil. Consome
 * o outbox do CRM (C1) no worker do atendimento e chama as APIs públicas do CRM (tarefa, opt-out)
 * e do atendimento (envio de template). Serve ao CRM mesmo sem o bot.
 */
import { MODULO_AUTOMACOES } from './constants.js';
import { registrarRotasDasAutomacoes } from './controllers/automacoes.controller.js';
import { CONFIGURACAO_DOS_GATILHOS } from './schemas/gatilhos.schema.js';

/** @type {import('#core/types/module.js').Module} */
export const automacoesModule = {
  key: MODULO_AUTOMACOES,
  name: 'Automações',
  // A regra (gatilhos e ações) e o limite de mensagens por pessoa (S2-A18).
  configuracoes: [CONFIGURACAO_DOS_GATILHOS],
  // Autenticação e módulo contratado já são aplicados por `#api/app.js`.
  async registerRoutes(app) {
    registrarRotasDasAutomacoes(app);
  },
};
