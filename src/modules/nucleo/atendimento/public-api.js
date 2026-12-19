/**
 * @file Fachada da API pública interna do atendimento exposta ao core e a outros módulos via
 * registro.
 */
import { lerSinaisDeOnboarding } from './adapters/onboarding.repository.js';
import {
  enviarTemplateDeLembrete,
  estadoDasMensagens,
  listarTemplatesParaLembrete,
} from './envio/services/lembrete-template.service.js';

/**
 * A API pública do atendimento: fica em `Module.apiPublica` e quem usa a
 * obtém por `obterApiPublica('atendimento')` (`#core/registry/modules.js`),
 * nunca por import.
 *
 * - `sinaisDeOnboarding(tenantId)`: os itens do guia (M3) que o atendimento
 *   calcula, por chave do registro do core. Leitura de sistema, sem `Ator`.
 * - `listarTemplatesParaLembrete(tenantId)`, `enviarTemplateDeLembrete(tenantId, pedido)` e
 *   `estadoDasMensagens(tenantId, ids)`: o lembrete de tarefa por WhatsApp do CRM (M6.3), de
 *   sistema, sem `Ator`. O envio recusa com `AppError` e `details.motivo`.
 *
 * @type {import('#core/types/module.js').ApiPublica}
 */
export const apiPublicaDoAtendimento = Object.freeze({
  sinaisDeOnboarding: lerSinaisDeOnboarding,
  listarTemplatesParaLembrete,
  enviarTemplateDeLembrete,
  estadoDasMensagens,
});
