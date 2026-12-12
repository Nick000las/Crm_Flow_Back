/**
 * @file A conta do orçamento (S2-D02), pura: totais em centavos inteiros, arredondamento, teto de
 * desconto, validade e a situação efetiva (`expirado` calculado na consulta). Não lê banco nem
 * lança `AppError`: quem decide o erro é `orcamentos.service.js`. O total que vale é sempre o
 * daqui; o que o cliente manda como total é ignorado (nem existe no esquema de entrada).
 * @layer service
 */
import {
  CEM_POR_CENTO_EM_CENTESIMOS,
  CENTESIMOS_POR_PONTO,
  descontosEmCascataCabemNoTeto,
  percentualEfetivoEmCascata,
  tetoDefinido,
  tetoDoProduto,
} from '#shared/dinheiro/teto-de-desconto.js';

import { SITUACOES_ORCAMENTO, SITUACOES_QUE_EXPIRAM } from '../constants.js';

const CEM_POR_CENTO = BigInt(CEM_POR_CENTO_EM_CENTESIMOS);
const UM_DIA_MS = 86_400_000;
const TAMANHO_DA_DATA = 10;

/**
 * @typedef {{ quantidade: number, precoUnitarioCentavos: number, descontoCentesimos: number,
 *   catalogoItemId?: string | null }} ItemParaCalculo
 * @typedef {{ brutoCentavos: number, descontoCentavos: number, totalCentavos: number }} TotaisDoItem
 * @typedef {{
 *   itens: TotaisDoItem[], subtotalCentavos: number, descontoItensCentavos: number,
 *   somaDosItensCentavos: number, descontoGeralCentavos: number, descontoCentavos: number,
 *   totalCentavos: number,
 * }} TotaisDoOrcamento
 */

/**
 * O desconto em centavos de um percentual sobre um valor, arredondado PARA BAIXO até o centavo:
 * o desconto nunca passa do percentual autorizado (e o total nunca fica abaixo do exato). Conta
 * em BigInt: `bruto × centésimos` passa do inteiro seguro do JavaScript em orçamentos grandes.
 *
 * @param {number} valorCentavos
 * @param {number} centesimos
 */
export function descontoArredondado(valorCentavos, centesimos) {
  return Number((BigInt(valorCentavos) * BigInt(centesimos)) / CEM_POR_CENTO);
}

/**
 * Os totais do orçamento. Por item: bruto = quantidade × preço; desconto do item arredondado para
 * baixo; total do item = bruto − desconto. O desconto geral incide sobre a soma dos totais dos
 * itens, também arredondado para baixo. Total = soma dos itens − desconto geral.
 *
 * @param {{ itens: ItemParaCalculo[], descontoGeralCentesimos: number }} orcamento
 * @returns {TotaisDoOrcamento}
 */
export function calcularTotais({ itens, descontoGeralCentesimos }) {
  const totaisDosItens = itens.map(({ quantidade, precoUnitarioCentavos, descontoCentesimos }) => {
    const brutoCentavos = quantidade * precoUnitarioCentavos;
    const descontoCentavos = descontoArredondado(brutoCentavos, descontoCentesimos);

    return { brutoCentavos, descontoCentavos, totalCentavos: brutoCentavos - descontoCentavos };
  });
  const somar = (campo) => totaisDosItens.reduce((soma, item) => soma + item[campo], 0);
  const subtotalCentavos = somar('brutoCentavos');
  const descontoItensCentavos = somar('descontoCentavos');
  const somaDosItensCentavos = somar('totalCentavos');
  const descontoGeralCentavos = descontoArredondado(somaDosItensCentavos, descontoGeralCentesimos);

  return {
    itens: totaisDosItens,
    subtotalCentavos,
    descontoItensCentavos,
    somaDosItensCentavos,
    descontoGeralCentavos,
    descontoCentavos: descontoItensCentavos + descontoGeralCentavos,
    totalCentavos: somaDosItensCentavos - descontoGeralCentavos,
  };
}

/**
 * @typedef {{ indice: number, tetoPercentual: number | null, descontoEfetivoPercentual: number }} EstouroDoTeto
 * @typedef {{
 *   cabe: boolean, semTeto: boolean, tetoPercentual: number | null, estouros: EstouroDoTeto[],
 * }} ConferenciaDoTeto
 */

/**
 * Confere o desconto de cada item contra o teto (o do produto do catálogo ou o geral). O desconto
 * efetivo do item combina o dele e o geral do orçamento, em cascata. Sem teto definido, qualquer
 * desconto maior que zero estoura (comportamento do S2-A10).
 *
 * @param {{ itens: ItemParaCalculo[], descontoGeralCentesimos: number }} orcamento
 * @param {import('#shared/dinheiro/teto-de-desconto.js').TetoDeDesconto | null} teto
 * @returns {ConferenciaDoTeto}
 */
export function conferirTeto({ itens, descontoGeralCentesimos }, teto) {
  /** @type {EstouroDoTeto[]} */
  const estouros = [];

  itens.forEach((item, indice) => {
    const descontos = [item.descontoCentesimos, descontoGeralCentesimos];

    if (descontos.every((desconto) => desconto === 0)) {
      return;
    }

    const tetoPercentual = tetoDoProduto(teto, item.catalogoItemId ?? null);

    if (!descontosEmCascataCabemNoTeto(descontos, tetoPercentual)) {
      estouros.push({
        indice,
        tetoPercentual,
        descontoEfetivoPercentual: percentualEfetivoEmCascata(descontos),
      });
    }
  });

  return {
    cabe: estouros.length === 0,
    semTeto: !tetoDefinido(teto),
    tetoPercentual: typeof teto?.percentualMaximo === 'number' ? teto.percentualMaximo : null,
    estouros,
  };
}

/** @param {number} centesimos */
export const centesimosParaPercentual = (centesimos) => centesimos / CENTESIMOS_POR_PONTO;

/**
 * `AAAA-MM-DD` + dias, em UTC (só a data importa).
 *
 * @param {string} data
 * @param {number} dias
 */
export function somarDias(data, dias) {
  return new Date(Date.parse(`${data}T00:00:00Z`) + dias * UM_DIA_MS)
    .toISOString()
    .slice(0, TAMANHO_DA_DATA);
}

/**
 * Data `AAAA-MM-DD` de um valor de coluna DATE (o driver devolve `Date` à meia-noite UTC).
 *
 * @param {Date | string} valor
 */
export function dataDaColuna(valor) {
  return (valor instanceof Date ? valor.toISOString() : String(valor)).slice(0, TAMANHO_DA_DATA);
}

/**
 * A situação que vale na consulta: rascunho ou enviado com a validade antes de hoje viram
 * `expirado`. Aceito e recusado ficam como estão. Vale até o fim do dia da validade.
 *
 * @param {string} situacaoGravada
 * @param {string} validade  `AAAA-MM-DD`
 * @param {string} hoje  `AAAA-MM-DD` no fuso do tenant
 */
export function situacaoEfetiva(situacaoGravada, validade, hoje) {
  if (SITUACOES_QUE_EXPIRAM.includes(/** @type {any} */ (situacaoGravada)) && validade < hoje) {
    return SITUACOES_ORCAMENTO.EXPIRADO;
  }

  return situacaoGravada;
}
