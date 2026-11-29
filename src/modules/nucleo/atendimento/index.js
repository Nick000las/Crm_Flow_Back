import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from './constants.js';
import { autorizarArquivo } from './services/arquivos.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';

/**
 * Atendimento (S0-09): conversas e mensagens do canal WhatsApp. Neste marco é
 * o esqueleto (tabelas da 0070, flags e reconciliação) mais o gancho de
 * leitura da mídia (C5, B5): webhooks e consumidores de evento vêm nos marcos
 * seguintes.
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
  // módulo, antes destas rotas. Sem rota de negócio ainda: as próximas
  // entregas penduram as delas aqui.
  async registerRoutes() {},
};
