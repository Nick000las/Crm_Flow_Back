/**
 * @file O financeiro da plataforma (M7.3): o pagamento manual que o MASTER lança para um cliente
 * vira um lançamento a receber, já quitado, no tenant da plataforma. O gancho do módulo lança na
 * hora; o job importa o que faltou (e o histórico). Idempotente.
 */
import { listarPagamentosRecebidos } from '#core/tenant/cobranca.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { idDoTenantDaPlataforma } from '#core/tenant/plataforma.js';

import { lancarPagamentos } from '../adapters/plataforma.repository.js';
import { CONTA_DA_PLATAFORMA, MODULO_FINANCEIRO } from '../constants.js';

/**
 * Forma do pagamento manual → forma do financeiro. O pagamento manual não separa crédito de
 * débito (`cartao`), então vira crédito.
 */
const FORMAS = Object.freeze({
  pix: 'pix',
  boleto: 'boleto',
  transferencia: 'transferencia',
  cartao: 'cartao_credito',
  outro: 'outro',
});

/**
 * @param {string} tenantId
 * @param {import('#core/types/module.js').PagamentoRecebido[]} pagamentos
 */
const lancar = (tenantId, pagamentos) =>
  lancarPagamentos(tenantId, pagamentos, {
    categoriaChave: CONTA_DA_PLATAFORMA.categoriaChave,
    formas: FORMAS,
  });

/**
 * Gancho `Module.aoPagamentoRecebido`: lança no tenant da plataforma, se ele existe e tem o
 * financeiro ativo; senão não faz nada.
 *
 * @param {import('#core/types/module.js').PagamentoRecebido} pagamento
 * @returns {Promise<number>}
 */
export async function lancarPagamentoDeCliente(pagamento) {
  const plataforma = await idDoTenantDaPlataforma();

  if (!plataforma || !(await moduloAtivo(plataforma, MODULO_FINANCEIRO))) {
    return 0;
  }

  return lancar(plataforma, [pagamento]);
}

/**
 * Importa os pagamentos manuais que ainda não viraram lançamento, se `tenantId` é o da
 * plataforma (para qualquer outro, não há nada a fazer). `clientes` restringe os tenants lidos
 * (testes).
 *
 * @param {string} tenantId
 * @param {{ clientes?: string[] }} [opcoes]
 * @returns {Promise<number>} quantos lançamentos foram criados
 */
export async function importarPagamentosDeClientes(tenantId, { clientes } = {}) {
  if (tenantId !== (await idDoTenantDaPlataforma())) {
    return 0;
  }

  return lancar(tenantId, await listarPagamentosRecebidos({ clientes }));
}
