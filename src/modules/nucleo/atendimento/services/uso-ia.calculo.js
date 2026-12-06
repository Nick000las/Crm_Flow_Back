/**
 * @file Cálculos puros de custo, consumo e bloqueio de uso de IA.
 */
import { erroDeValidacao } from '#core/errors/app-error.js';

import { MOTIVOS_DO_BLOQUEIO_DA_IA, PRECOS_IA, USO_IA } from '../constants.js';

/**
 * Contas do uso de IA (C6): custo da chamada pela tabela de preços, percentual
 * do teto e mês no fuso da empresa. Funções puras, sem banco nem rede.
 */

/** @param {string} modelo */
export function precoDoModelo(modelo) {
  return Object.hasOwn(PRECOS_IA.MODELOS, modelo) ? PRECOS_IA.MODELOS[modelo] : null;
}

/** @param {number} valor @param {number} casas */
function arredondar(valor, casas) {
  const fator = USO_IA.BASE_DECIMAL ** casas;

  return Math.round(valor * fator) / fator;
}

/**
 * Custo da chamada em centavos de real, com `CASAS_DO_CUSTO` casas (fração de
 * centavo).
 *
 * - `tokens` (padrão): `tokensEntrada` já inclui os de cache (a OpenAI informa
 *   `prompt_tokens` e `prompt_tokens_details.cached_tokens`): os de cache saem
 *   pelo preço de cache e o resto da entrada pelo preço de entrada.
 * - `minutos`: `quantidade` de minutos de áudio vezes o preço por minuto.
 *
 * Modelo fora da tabela, ou de outra unidade que a pedida, devolve `null`
 * (quem chama recusa).
 *
 * @param {{
 *   modelo: string, unidade?: string, quantidade?: number,
 *   tokensEntrada?: number, tokensSaida?: number, tokensCache?: number,
 * }} uso
 * @returns {number | null}
 */
export function custoEmCentavos({
  modelo,
  unidade = USO_IA.UNIDADES.TOKENS,
  quantidade = 0,
  tokensEntrada = 0,
  tokensSaida = 0,
  tokensCache = 0,
}) {
  const preco = precoDoModelo(modelo);

  if (!preco || preco.unidade !== unidade) {
    return null;
  }

  const dolares =
    unidade === USO_IA.UNIDADES.MINUTOS
      ? quantidade * preco.porMinuto
      : custoDeTokensEmDolares(preco, { tokensEntrada, tokensSaida, tokensCache });

  return arredondar(
    dolares * PRECOS_IA.CAMBIO_REAIS_POR_DOLAR * PRECOS_IA.CENTAVOS_POR_REAL,
    USO_IA.CASAS_DO_CUSTO,
  );
}

/**
 * @param {{ entrada: number, entradaEmCache: number, saida: number }} preco
 * @param {{ tokensEntrada: number, tokensSaida: number, tokensCache: number }} tokens
 */
function custoDeTokensEmDolares(preco, { tokensEntrada, tokensSaida, tokensCache }) {
  const emCache = Math.min(tokensCache, tokensEntrada);

  return (
    ((tokensEntrada - emCache) * preco.entrada +
      emCache * preco.entradaEmCache +
      tokensSaida * preco.saida) /
    PRECOS_IA.TOKENS_POR_UNIDADE_DE_PRECO
  );
}

/**
 * Segundos de áudio em minutos, com `CASAS_DA_QUANTIDADE` casas. Duração
 * ausente ou inválida vira o mínimo de 1 segundo (nunca estima pelo arquivo).
 *
 * @param {unknown} segundos
 * @returns {{ minutos: number, duracaoAusente: boolean }}
 */
export function segundosEmMinutos(segundos) {
  const valida = typeof segundos === 'number' && Number.isFinite(segundos) && segundos > 0;
  const base = valida ? segundos : USO_IA.DURACAO_MINIMA_SEGUNDOS;
  const minutos = arredondar(base / USO_IA.SEGUNDOS_POR_MINUTO, USO_IA.CASAS_DA_QUANTIDADE);

  return {
    minutos: Math.max(minutos, 1 / USO_IA.BASE_DECIMAL ** USO_IA.CASAS_DA_QUANTIDADE),
    duracaoAusente: !valida,
  };
}

/**
 * Texto numérico do banco (`"12.3400"`) em inteiro na escala do custo, sem
 * erro de ponto flutuante.
 *
 * @param {string | number} valor
 */
export function emEscalaDoCusto(valor) {
  const [inteiro, fracao = ''] = String(valor).split('.');
  const casas = fracao.padEnd(USO_IA.CASAS_DO_CUSTO, '0').slice(0, USO_IA.CASAS_DO_CUSTO);

  return BigInt(`${inteiro}${casas}`);
}

/** @param {number} tetoCentavos */
const tetoEmEscala = (tetoCentavos) =>
  BigInt(tetoCentavos) * BigInt(USO_IA.BASE_DECIMAL) ** BigInt(USO_IA.CASAS_DO_CUSTO);

/**
 * O gasto do mês já chegou ao teto? (Teto 0 sempre chegou.)
 *
 * @param {string | number} total  soma do mês, em centavos
 * @param {number} tetoCentavos
 */
export function chegouAoTeto(total, tetoCentavos) {
  return emEscalaDoCusto(total) >= tetoEmEscala(tetoCentavos);
}

/**
 * Percentual do teto **cortado** (nunca arredondado para cima) em
 * `CASAS_DO_PERCENTUAL` casas, em conta inteira: é o único percentual (tela,
 * nível do aviso), como no armazenamento. Sem teto, ou com teto 0 (não há
 * base de cálculo), `null`.
 *
 * @param {string | number} total  soma do mês, em centavos
 * @param {number | null | undefined} tetoCentavos
 * @returns {number | null}
 */
export function percentualDoTeto(total, tetoCentavos) {
  if (tetoCentavos === null || tetoCentavos === undefined || tetoCentavos <= 0) {
    return null;
  }

  const fator = BigInt(USO_IA.BASE_DECIMAL) ** BigInt(USO_IA.CASAS_DO_PERCENTUAL);
  const cortado =
    (emEscalaDoCusto(total) * BigInt(USO_IA.CEM_POR_CENTO) * fator) / tetoEmEscala(tetoCentavos);

  return Number(cortado) / Number(fator);
}

/**
 * O custo do banco como número com `CASAS_DO_CUSTO` casas.
 *
 * @param {string | number} total
 */
export const custoComoNumero = (total) => arredondar(Number(total), USO_IA.CASAS_DO_CUSTO);

/**
 * Mês `AAAA-MM` de um instante, no fuso da empresa.
 *
 * @param {Date} instante
 * @param {string} fuso  nome IANA
 */
export function mesDoInstante(instante, fuso) {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(instante);
  const valor = (/** @type {string} */ tipo) => partes.find((parte) => parte.type === tipo)?.value;

  return `${valor('year')}-${valor('month')}`;
}

/**
 * Confere o `AAAA-MM`; 400 se inválido.
 *
 * @param {unknown} mes
 * @returns {string}
 */
export function validarMes(mes) {
  if (typeof mes !== 'string' || !USO_IA.FORMATO_DO_MES.test(mes)) {
    throw erroDeValidacao('mes', 'Mês inválido: use o formato AAAA-MM.');
  }

  return mes;
}

/**
 * Por que a IA está barrada, ou `null` se pode usar. Ordem: desligada, sem
 * teto, teto atingido (a chamada que cruza o teto passa; a seguinte é barrada).
 *
 * @param {{ iaLigada: boolean, tetoCentavos: number | null, total: string | number }} estado
 * @returns {string | null}
 */
export function motivoDoBloqueio({ iaLigada, tetoCentavos, total }) {
  if (!iaLigada) {
    return MOTIVOS_DO_BLOQUEIO_DA_IA.IA_DESLIGADA;
  }

  if (tetoCentavos === null) {
    return MOTIVOS_DO_BLOQUEIO_DA_IA.TETO_NAO_DEFINIDO;
  }

  return chegouAoTeto(total, tetoCentavos) ? MOTIVOS_DO_BLOQUEIO_DA_IA.TETO_MENSAL : null;
}
