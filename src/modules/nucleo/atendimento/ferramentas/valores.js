/**
 * @file Validação de valores em dinheiro do motor de ferramentas (S2-A10, VEN-08): o helper que
 * toda ferramenta que mexe com preço ou desconto usa. Confere em código, nunca no prompt: valor
 * negativo, zero indevido, moeda errada, fração de centavo, valor absurdo e desconto acima do
 * teto do dono são recusados com `ErroDeFerramenta` (código fechado, só o caminho do campo).
 * Funções puras; o teto vem de quem chama (`services/valores.service.js` lê o do tenant).
 */
import { CODIGOS_DA_FERRAMENTA, LIMITES_DOS_VALORES } from './constants.js';
import { ErroDeFerramenta } from './erros.js';

const C = CODIGOS_DA_FERRAMENTA;
const L = LIMITES_DOS_VALORES;

/** Centésimos de ponto percentual por ponto (10,25 % = 1025). */
const CENTESIMOS = L.CENTESIMOS_POR_PONTO;
/** 100 % em centésimos de ponto. */
const CEM_POR_CENTO = L.PERCENTUAL_MAXIMO * CENTESIMOS;

/**
 * Um valor que a entrada da ferramenta carrega.
 *
 * - `valor`: um preço, total ou parcela, em centavos inteiros.
 * - `desconto`: o desconto sobre um preço cheio, dado pelo preço final (`precoFinalCentavos`), pelo
 *   percentual (`percentual`, até 2 casas) ou pelos dois (têm de bater).
 *
 * @typedef {{
 *   tipo: 'valor', campo: string, centavos: unknown, moeda?: unknown, permiteZero?: boolean,
 * } | {
 *   tipo: 'desconto', campo: string, precoCheioCentavos: unknown, precoFinalCentavos?: unknown,
 *   percentual?: unknown, produtoId?: string | null, moeda?: unknown,
 * }} ValorDaFerramenta
 *
 * O teto de desconto do tenant (`atendimento.vendas.teto_desconto`). `percentualMaximo: null` =
 * sem teto: nenhum desconto passa.
 *
 * @typedef {{
 *   percentualMaximo: number | null,
 *   porProduto?: { produtoId: string, percentualMaximo: number }[],
 * }} TetoDeDesconto
 *
 * @typedef {{
 *   precoCheioCentavos: number, precoFinalCentavos: number, descontoCentavos: number,
 *   percentual: number, tetoPercentual: number,
 * }} DescontoConferido
 */

/** @param {string} campo */
const invalido = (campo) => new ErroDeFerramenta(C.VALOR_INVALIDO, { campos: [campo] });

/**
 * Confere a moeda: só a do tenant (hoje BRL). Ausente vale como BRL.
 *
 * @param {unknown} moeda
 * @param {string} campo
 */
export function conferirMoeda(moeda, campo) {
  if (moeda !== undefined && moeda !== null && moeda !== L.MOEDA) {
    throw invalido(campo);
  }

  return L.MOEDA;
}

/**
 * Um valor em centavos: inteiro (sem fração de centavo), finito, não negativo, até o máximo; zero
 * só quando `permiteZero`.
 *
 * @param {unknown} centavos
 * @param {{ campo: string, permiteZero?: boolean, moeda?: unknown }} opcoes
 * @returns {number}
 */
export function validarValorEmCentavos(centavos, { campo, permiteZero = false, moeda }) {
  conferirMoeda(moeda, campo);

  if (
    typeof centavos !== 'number' ||
    !Number.isSafeInteger(centavos) ||
    centavos < 0 ||
    centavos > L.MAXIMO_CENTAVOS ||
    (centavos === 0 && !permiteZero)
  ) {
    throw invalido(campo);
  }

  return centavos;
}

/**
 * Reais (número ou texto `"99,90"`/`"99.90"`) para centavos. Mais de 2 casas é arredondamento
 * absurdo (o modelo calculou e não arredondou): recusa em vez de arredondar por conta própria.
 *
 * @param {unknown} reais
 * @param {{ campo: string, permiteZero?: boolean }} opcoes
 */
export function reaisParaCentavos(reais, { campo, permiteZero = false }) {
  const texto = typeof reais === 'number' ? String(reais) : typeof reais === 'string' ? reais : '';
  const lido = /^(\d{1,10})(?:[.,](\d{1,2}))?$/u.exec(texto.trim());

  if (!lido) {
    throw invalido(campo);
  }

  const centavos =
    Number(lido[1]) * L.CENTAVOS_POR_REAL +
    Number((lido[2] ?? '0').padEnd(L.CASAS_DOS_CENTAVOS, '0'));

  return validarValorEmCentavos(centavos, { campo, permiteZero });
}

/**
 * Percentual em centésimos de ponto (10,25 → 1025): 0 a 100, até 2 casas. Fora disso, recusa.
 *
 * @param {unknown} percentual
 * @param {string} campo
 */
export function percentualEmCentesimos(percentual, campo) {
  if (typeof percentual !== 'number' || !Number.isFinite(percentual)) {
    throw invalido(campo);
  }

  const centesimos = Math.round(percentual * CENTESIMOS);

  if (
    Math.abs(centesimos - percentual * CENTESIMOS) > L.FOLGA_DO_PERCENTUAL ||
    centesimos < 0 ||
    centesimos > CEM_POR_CENTO
  ) {
    throw invalido(campo);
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
 * Confere um desconto contra o teto. Recusa (`valor_invalido`) preço cheio ou final inválido,
 * final maior que o cheio, percentual e final que não batem; e (`desconto_acima_do_teto`)
 * qualquer desconto acima do teto do produto ou do geral. Sem teto, só desconto zero passa.
 * A conta é inteira (centavos × centésimos de ponto): sem arredondamento a favor do modelo.
 *
 * @param {Extract<ValorDaFerramenta, { tipo: 'desconto' }>} pedido
 * @param {TetoDeDesconto | null | undefined} teto
 * @returns {DescontoConferido}
 */
export function validarDesconto(pedido, teto) {
  const { campo } = pedido;
  const cheio = validarValorEmCentavos(pedido.precoCheioCentavos, { campo, moeda: pedido.moeda });
  const temFinal = pedido.precoFinalCentavos !== undefined && pedido.precoFinalCentavos !== null;
  const temPercentual = pedido.percentual !== undefined && pedido.percentual !== null;

  if (!temFinal && !temPercentual) {
    throw invalido(campo);
  }

  const centesimos = temPercentual ? percentualEmCentesimos(pedido.percentual, campo) : null;
  const final = temFinal
    ? validarValorEmCentavos(pedido.precoFinalCentavos, { campo, permiteZero: true })
    : Math.round((cheio * (CEM_POR_CENTO - /** @type {number} */ (centesimos))) / CEM_POR_CENTO);

  if (final > cheio) {
    throw invalido(campo);
  }

  if (
    temFinal &&
    centesimos !== null &&
    Math.abs(final - (cheio * (CEM_POR_CENTO - centesimos)) / CEM_POR_CENTO) > L.TOLERANCIA_CENTAVOS
  ) {
    throw invalido(campo);
  }

  const descontoCentavos = cheio - final;
  const tetoPercentual = tetoDoProduto(teto, pedido.produtoId);
  const tetoEmCentesimos =
    tetoPercentual === null ? 0 : percentualEmCentesimos(tetoPercentual, 'teto');

  // desconto / cheio <= teto  ⇔  desconto × 100 % <= teto × cheio (inteiros, sem arredondar).
  if (descontoCentavos * CEM_POR_CENTO > tetoEmCentesimos * cheio) {
    throw new ErroDeFerramenta(C.DESCONTO_ACIMA_DO_TETO, { campos: [campo] });
  }

  return {
    precoCheioCentavos: cheio,
    precoFinalCentavos: final,
    descontoCentavos,
    percentual: Math.round((descontoCentavos * CEM_POR_CENTO) / cheio) / CENTESIMOS,
    tetoPercentual: tetoPercentual ?? 0,
  };
}

/**
 * Se a ferramenta declara algum desconto (precisa do teto do tenant para conferir).
 *
 * @param {{ concedeDesconto?: boolean }} ferramenta
 * @param {ValorDaFerramenta[]} valores
 */
export function precisaDoTeto(ferramenta, valores) {
  return ferramenta.concedeDesconto === true || valores.some((v) => v?.tipo === 'desconto');
}

/**
 * Lê os valores que a ferramenta declara para a entrada. A função `valores` que lança ou devolve
 * algo que não é lista vale como valor inválido (só restringe).
 *
 * @param {{ valores?: (entrada: any) => unknown }} ferramenta
 * @param {Record<string, unknown>} entrada
 * @returns {ValorDaFerramenta[]}
 */
export function valoresDaEntrada(ferramenta, entrada) {
  if (typeof ferramenta.valores !== 'function') {
    return [];
  }

  let valores;

  try {
    valores = ferramenta.valores(entrada);
  } catch {
    throw invalido('(valores)');
  }

  if (!Array.isArray(valores)) {
    throw invalido('(valores)');
  }

  return /** @type {ValorDaFerramenta[]} */ (valores);
}

/**
 * Confere todos os valores da entrada: o ponto único que o motor chama antes de sugerir e antes
 * de executar. Ferramenta que concede desconto sem teto definido: `sem_teto_de_desconto`.
 *
 * @param {{ concedeDesconto?: boolean, valores?: (entrada: any) => unknown }} ferramenta
 * @param {Record<string, unknown>} entrada
 * @param {TetoDeDesconto | null | undefined} teto
 * @returns {{ valores: number[], descontos: DescontoConferido[] }}
 */
export function conferirValores(ferramenta, entrada, teto) {
  const declarados = valoresDaEntrada(ferramenta, entrada);

  if (ferramenta.concedeDesconto === true && tetoDefinido(teto) === false) {
    throw new ErroDeFerramenta(C.SEM_TETO_DE_DESCONTO);
  }

  /** @type {{ valores: number[], descontos: DescontoConferido[] }} */
  const resultado = { valores: [], descontos: [] };

  for (const declarado of declarados) {
    const campo = typeof declarado?.campo === 'string' ? declarado.campo : '(valores)';

    if (declarado?.tipo === 'valor') {
      resultado.valores.push(
        validarValorEmCentavos(declarado.centavos, {
          campo,
          permiteZero: declarado.permiteZero === true,
          moeda: declarado.moeda,
        }),
      );
    } else if (declarado?.tipo === 'desconto') {
      resultado.descontos.push(validarDesconto({ ...declarado, campo }, teto));
    } else {
      throw invalido(campo);
    }
  }

  return resultado;
}

/**
 * Se o dono definiu algum teto (geral ou por produto).
 *
 * @param {TetoDeDesconto | null | undefined} teto
 */
export function tetoDefinido(teto) {
  return typeof teto?.percentualMaximo === 'number' || (teto?.porProduto?.length ?? 0) > 0;
}
