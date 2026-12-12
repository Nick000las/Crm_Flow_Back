/**
 * @file A conta do teto de desconto (S2-A10, VEN-08), pura e sem dono de módulo: o motor de
 * ferramentas do atendimento (`atendimento/ferramentas/valores.js`) e o orçamento do CRM
 * (S2-D02) conferem o desconto pela mesma regra. Tudo em inteiros: centavos e centésimos de
 * ponto percentual (10,25 % = 1025), sem arredondar a favor de ninguém. O teto em si é a chave
 * `atendimento.vendas.teto_desconto` da configuração por tenant: quem chama a lê e passa aqui.
 */

/** Centésimos de ponto percentual por ponto (10,25 % = 1025). */
export const CENTESIMOS_POR_PONTO = 100;

/** O maior percentual: 100 %. */
const PERCENTUAL_MAXIMO = 100;

/** 100 % em centésimos de ponto. */
export const CEM_POR_CENTO_EM_CENTESIMOS = PERCENTUAL_MAXIMO * CENTESIMOS_POR_PONTO;

/** Elemento neutro do produto em BigInt. */
const UM = BigInt(1);

/** Folga de ponto flutuante ao ler um percentual (10,1 × 100 = 1009,9999...). */
const FOLGA_DO_PERCENTUAL = 1e-6;

/**
 * O teto de desconto do tenant. `percentualMaximo: null` = sem teto: nenhum desconto passa.
 *
 * @typedef {{
 *   percentualMaximo: number | null,
 *   porProduto?: { produtoId: string, percentualMaximo: number }[],
 * }} TetoDeDesconto
 */

/**
 * Percentual (0 a 100, até 2 casas) em centésimos de ponto; `null` se não é um percentual válido
 * (não número, negativo, acima de 100 ou com mais de 2 casas).
 *
 * @param {unknown} percentual
 * @returns {number | null}
 */
export function percentualParaCentesimos(percentual) {
  if (typeof percentual !== 'number' || !Number.isFinite(percentual)) {
    return null;
  }

  const centesimos = Math.round(percentual * CENTESIMOS_POR_PONTO);

  if (
    Math.abs(centesimos - percentual * CENTESIMOS_POR_PONTO) > FOLGA_DO_PERCENTUAL ||
    centesimos < 0 ||
    centesimos > CEM_POR_CENTO_EM_CENTESIMOS
  ) {
    return null;
  }

  return centesimos;
}

/**
 * O teto que vale para o produto: o próprio dele, se o dono definiu; senão o geral. `null` = sem
 * teto (nenhum desconto passa).
 *
 * @param {TetoDeDesconto | null | undefined} teto
 * @param {string | null | undefined} produtoId
 * @returns {number | null}
 */
export function tetoDoProduto(teto, produtoId) {
  const doProduto = produtoId
    ? teto?.porProduto?.find((item) => item.produtoId === produtoId)
    : undefined;

  if (doProduto) {
    return doProduto.percentualMaximo;
  }

  return typeof teto?.percentualMaximo === 'number' ? teto.percentualMaximo : null;
}

/**
 * Se o dono definiu algum teto (geral ou por produto).
 *
 * @param {TetoDeDesconto | null | undefined} teto
 */
export function tetoDefinido(teto) {
  return typeof teto?.percentualMaximo === 'number' || (teto?.porProduto?.length ?? 0) > 0;
}

/**
 * O teto em centésimos; sem teto (ou teto mal formado), zero: só desconto zero passa.
 *
 * @param {number | null} tetoPercentual
 */
function tetoEmCentesimos(tetoPercentual) {
  return tetoPercentual === null ? 0 : (percentualParaCentesimos(tetoPercentual) ?? 0);
}

/**
 * Um desconto em centavos sobre um preço cheio cabe no teto? `desconto / cheio <= teto` conferido
 * como `desconto × 100 % <= teto × cheio`, em inteiros. Sem teto, só desconto zero.
 *
 * @param {{ descontoCentavos: number, cheioCentavos: number, tetoPercentual: number | null }} conta
 */
export function descontoCabeNoTeto({ descontoCentavos, cheioCentavos, tetoPercentual }) {
  return (
    descontoCentavos * CEM_POR_CENTO_EM_CENTESIMOS <=
    tetoEmCentesimos(tetoPercentual) * cheioCentavos
  );
}

/**
 * Descontos percentuais aplicados em cascata (ex.: o do item e depois o geral do orçamento) cabem
 * no teto? O desconto efetivo é `1 − Π(1 − dᵢ)`; cabe se `Π(1 − dᵢ) >= 1 − teto`, conferido em
 * inteiros: `Π(10000 − dᵢ) >= (10000 − teto) × 10000^(n−1)`. Sem teto, só se todos forem zero.
 *
 * @param {number[]} descontosEmCentesimos  cada um de 0 a 10000
 * @param {number | null} tetoPercentual
 */
export function descontosEmCascataCabemNoTeto(descontosEmCentesimos, tetoPercentual) {
  const cem = BigInt(CEM_POR_CENTO_EM_CENTESIMOS);
  const restante = descontosEmCentesimos.reduce(
    (produto, desconto) => produto * (cem - BigInt(desconto)),
    UM,
  );
  const minimo =
    (cem - BigInt(tetoEmCentesimos(tetoPercentual))) *
    cem ** BigInt(Math.max(descontosEmCentesimos.length - 1, 0));

  return descontosEmCentesimos.length === 0 || restante >= minimo;
}

/**
 * O desconto efetivo de descontos em cascata, em percentual com até 2 casas (arredondado para
 * cima, para a mensagem nunca dizer menos do que foi dado).
 *
 * @param {number[]} descontosEmCentesimos
 */
export function percentualEfetivoEmCascata(descontosEmCentesimos) {
  const cem = CEM_POR_CENTO_EM_CENTESIMOS;
  const restante = descontosEmCentesimos.reduce(
    (produto, desconto) => produto * (1 - desconto / cem),
    1,
  );

  return Math.ceil((1 - restante) * cem - FOLGA_DO_PERCENTUAL) / CENTESIMOS_POR_PONTO;
}
