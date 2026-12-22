/**
 * @file Definição e registro do módulo financeiro (M7.1): o núcleo de contas a pagar e a
 * receber do tenant. Exige o CRM (pessoa do lançamento).
 */
import { MODULO_FINANCEIRO } from './constants.js';
import { registrarRotasDeCadastros } from './controllers/cadastros.controller.js';
import { registrarRotasDeComissao } from './controllers/comissao.controller.js';
import { registrarRotasDeConciliacao } from './controllers/conciliacao.controller.js';
import { registrarRotasDeLancamentos } from './controllers/lancamentos.controller.js';
import { registrarRotasDeMovimentos } from './controllers/movimentos.controller.js';
import { autorizarArquivo } from './services/arquivos.service.js';
import { regraDeComissao } from './services/comissao.regra.js';
import { alvoDaComissao } from './services/comissao-assistente.service.js';
import { lancarPagamentoDeCliente } from './services/plataforma.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';

/**
 * Financeiro: lançamentos a pagar e a receber em centavos inteiros, categorias, contas,
 * parcelamento, recorrência, baixas (parcial, juros, desconto, comprovante, estorno),
 * transferência entre contas, fluxo de caixa, conciliação do extrato (OFX e CSV) e comissão gerada
 * pela baixa. Só o DONO usa. O job (recorrências, lixeira e pessoas mescladas) roda no `worker:crm`.
 *
 * @type {import('#core/types/module.js').Module}
 */
export const financeiroModule = {
  key: MODULO_FINANCEIRO,
  name: 'Financeiro',
  requer: ['crm'],
  // O suporte só entra se o pedido trouxer o financeiro e o DONO conceder; e só lê (20/12).
  sensivelNaImpersonacao: true,
  reconciliar: reconciliarTenant,
  // O pagamento manual de um cliente vira lançamento no tenant da plataforma (M7.3).
  aoPagamentoRecebido: lancarPagamentoDeCliente,
  // A comissão é uma regra versionada do tenant, em `/regras` (M7.4).
  tiposDeRegra: [regraDeComissao],
  alvosDoAssistente: [alvoDaComissao],
  // Quem lê o comprovante da baixa (`#core/armazenamento`, `urlAssinada`): só o DONO.
  autorizarArquivo,
  async registerRoutes(app) {
    registrarRotasDeCadastros(app);
    registrarRotasDeLancamentos(app);
    registrarRotasDeMovimentos(app);
    registrarRotasDeConciliacao(app);
    registrarRotasDeComissao(app);
  },
};
