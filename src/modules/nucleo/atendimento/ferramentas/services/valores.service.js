/**
 * @file Validação de valores das ferramentas com o teto do tenant (S2-A10, VEN-08): lê o teto de
 * desconto da configuração por tenant (S2-A18, com cache curto) só quando a ferramenta mexe com
 * desconto, e confere a entrada pelo helper puro `valores.js`. É o ponto que o executor e a
 * aprovação chamam antes de sugerir e antes de executar.
 * @layer service
 */
import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';

import { CHAVES_DO_MOTOR } from '../configuracoes.js';
import { conferirValores, precisaDoTeto, valoresDaEntrada } from '../valores.js';

/**
 * O teto de desconto do tenant (`{ percentualMaximo, porProduto }`). Sem escolha do dono: sem
 * teto (`percentualMaximo: null`), e nenhum desconto passa.
 *
 * @param {string} tenantId
 * @returns {Promise<import('../valores.js').TetoDeDesconto>}
 */
export async function lerTetoDeDesconto(tenantId) {
  return /** @type {import('../valores.js').TetoDeDesconto} */ (
    await lerConfiguracao(tenantId, CHAVES_DO_MOTOR.TETO_DE_DESCONTO)
  );
}

/**
 * Confere os valores em dinheiro da entrada da ferramenta. Lança `ErroDeFerramenta`
 * (`valor_invalido`, `desconto_acima_do_teto`, `sem_teto_de_desconto`). Ferramenta sem valores
 * declarados: nada a conferir, nem consulta o banco.
 *
 * @param {string} tenantId
 * @param {{ concedeDesconto?: boolean, valores?: (entrada: any) => unknown }} ferramenta
 * @param {Record<string, unknown>} entrada
 */
export async function conferirValoresDoPedido(tenantId, ferramenta, entrada) {
  const declarados = valoresDaEntrada(ferramenta, entrada);

  if (declarados.length === 0 && ferramenta.concedeDesconto !== true) {
    return { valores: [], descontos: [] };
  }

  const teto = precisaDoTeto(ferramenta, declarados) ? await lerTetoDeDesconto(tenantId) : null;

  return conferirValores(ferramenta, entrada, teto);
}
