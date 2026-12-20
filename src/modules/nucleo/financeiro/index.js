/**
 * @file Definição e registro do módulo financeiro (M7.1): o núcleo de contas a pagar e a
 * receber do tenant. Exige o CRM (pessoa do lançamento).
 */
import { MODULO_FINANCEIRO } from './constants.js';
import { registrarRotasDeCadastros } from './controllers/cadastros.controller.js';
import { registrarRotasDeLancamentos } from './controllers/lancamentos.controller.js';
import { registrarRotasDeMovimentos } from './controllers/movimentos.controller.js';
import { autorizarArquivo } from './services/arquivos.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';

/**
 * Financeiro: lançamentos a pagar e a receber em centavos inteiros, categorias, contas,
 * parcelamento, recorrência, baixas (parcial, juros, desconto, comprovante, estorno),
 * transferência entre contas e fluxo de caixa. Só o DONO usa. O job (recorrências, lixeira e
 * pessoas mescladas) roda no `worker:crm`.
 *
 * @type {import('#core/types/module.js').Module}
 */
export const financeiroModule = {
  key: MODULO_FINANCEIRO,
  name: 'Financeiro',
  requer: ['crm'],
  reconciliar: reconciliarTenant,
  // Quem lê o comprovante da baixa (`#core/armazenamento`, `urlAssinada`): só o DONO.
  autorizarArquivo,
  async registerRoutes(app) {
    registrarRotasDeCadastros(app);
    registrarRotasDeLancamentos(app);
    registrarRotasDeMovimentos(app);
  },
};
