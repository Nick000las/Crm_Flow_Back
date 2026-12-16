/**
 * @file Resposta longa dividida (S2-G09, RESP-07): funções puras que quebram a resposta do bot em
 * duas ou três mensagens curtas, só entre parágrafos ou frases (nunca dentro de uma lista, de um
 * preço ou de uma frase), calculam quantas partes cabem na folga do anti-loop e o intervalo
 * natural entre uma parte e a seguinte.
 */
import { LIMITES_DO_LOOP } from '../protecao/constants.js';
import { DIVISAO } from './constants.js';

/** Linha de lista: "- item", "* item", "• item", "1. item", "1) item". */
const LINHA_DE_LISTA = /^\s*(?:[-*•]|\d{1,2}[.)])\s+/u;

/**
 * Fim de frase: ".", "!", "?" ou "…" seguido de espaço e de uma letra maiúscula (ou abertura).
 * "R$ 1.200,00" e "3.5" não quebram (o ponto não vem seguido de espaço).
 */
const FIM_DE_FRASE = /([.!?…]+)\s+(?=[\p{Lu}"“(¿¡])/gu;

/**
 * @typedef {{ texto: string, separador: string }} Unidade  um trecho que nunca se quebra e o
 *   separador que vinha antes dele (`\n\n` entre parágrafos, espaço entre frases)
 */

/**
 * A palavra antes do ponto é abreviação ("Sr.", "Av.", "nº.")? Então o ponto não fecha a frase.
 *
 * @param {string} antes  o texto até o ponto, sem ele
 */
function terminaEmAbreviacao(antes) {
  const ultima = antes.split(/\s+/u).at(-1)?.toLowerCase() ?? '';

  return DIVISAO.ABREVIACOES.includes(ultima);
}

/**
 * As frases de um parágrafo sem lista.
 *
 * @param {string} paragrafo
 * @returns {string[]}
 */
function frasesDoParagrafo(paragrafo) {
  /** @type {string[]} */
  const frases = [];
  let inicio = 0;

  for (const casamento of paragrafo.matchAll(FIM_DE_FRASE)) {
    const fimDoPonto = /** @type {number} */ (casamento.index) + casamento[1].length;
    const antes = paragrafo.slice(inicio, casamento.index);

    if (casamento[1] === '.' && terminaEmAbreviacao(antes)) {
      continue;
    }

    frases.push(paragrafo.slice(inicio, fimDoPonto).trim());
    inicio = /** @type {number} */ (casamento.index) + casamento[0].length;
  }

  frases.push(paragrafo.slice(inicio).trim());

  return frases.filter(Boolean);
}

/**
 * O texto em unidades que nunca se quebram: parágrafo com lista (ou com mais de uma linha) fica
 * inteiro; parágrafo corrido vira frases. Unidade que termina em ":" gruda na seguinte (a
 * introdução de uma lista nunca sai sozinha).
 *
 * @param {string} texto
 * @returns {Unidade[]}
 */
export function unidadesDoTexto(texto) {
  /** @type {Unidade[]} */
  const unidades = [];
  const paragrafos = texto
    .split(/\n\s*\n/u)
    .map((paragrafo) => paragrafo.trim())
    .filter(Boolean);

  for (const paragrafo of paragrafos) {
    const linhas = paragrafo.split('\n');
    const inteiro = linhas.length > 1 || linhas.some((linha) => LINHA_DE_LISTA.test(linha));
    const pedacos = inteiro ? [paragrafo] : frasesDoParagrafo(paragrafo);

    pedacos.forEach((pedaco, i) => {
      unidades.push({ texto: pedaco, separador: i === 0 ? '\n\n' : ' ' });
    });
  }

  // A introdução ("Temos estes planos:") gruda no que vem depois.
  /** @type {Unidade[]} */
  const coladas = [];

  for (const unidade of unidades) {
    const anterior = coladas.at(-1);

    if (anterior && anterior.texto.trimEnd().endsWith(':')) {
      anterior.texto = `${anterior.texto}${unidade.separador}${unidade.texto}`;
    } else {
      coladas.push({ ...unidade });
    }
  }

  return coladas;
}

/** @param {Unidade[]} unidades */
const juntar = (unidades) =>
  unidades
    .map((unidade, i) => (i === 0 ? unidade.texto : `${unidade.separador}${unidade.texto}`))
    .join('');

/**
 * Divide a resposta em até `maxPartes` mensagens de tamanho parecido, só entre unidades. Curta,
 * sem ponto de corte ou com `maxPartes` < 2: uma parte só, o texto como veio. Nenhuma parte fica
 * abaixo de `DIVISAO.MIN_POR_PARTE` (junta com a anterior).
 *
 * @param {string | null | undefined} texto
 * @param {{ maxPartes?: number }} [opcoes]
 * @returns {string[]}
 */
export function dividirResposta(texto, { maxPartes = DIVISAO.MAX_PARTES } = {}) {
  if (typeof texto !== 'string' || !texto.trim()) {
    return [];
  }

  const limite = Math.min(Math.floor(maxPartes), DIVISAO.MAX_PARTES);

  if (limite < DIVISAO.MIN_PARTES || texto.length < DIVISAO.MIN_CARACTERES) {
    return [texto];
  }

  const unidades = unidadesDoTexto(texto);

  if (unidades.length < DIVISAO.MIN_PARTES) {
    return [texto];
  }

  const total = juntar(unidades).length;
  const quantas = Math.min(
    limite,
    unidades.length,
    Math.max(DIVISAO.MIN_PARTES, Math.floor(total / DIVISAO.ALVO_POR_PARTE)),
  );
  const alvo = total / quantas;
  /** @type {Unidade[][]} */
  const grupos = [[]];

  for (const unidade of unidades) {
    const atual = /** @type {Unidade[]} */ (grupos.at(-1));

    if (
      atual.length > 0 &&
      grupos.length < quantas &&
      juntar(atual).length >= alvo * DIVISAO.FRACAO_DO_ALVO
    ) {
      grupos.push([unidade]);
    } else {
      atual.push(unidade);
    }
  }

  /** @type {{ texto: string, separador: string }[]} */
  const partes = [];

  for (const grupo of grupos) {
    const parte = { texto: juntar(grupo).trim(), separador: grupo[0].separador };
    const anterior = partes.at(-1);

    // Parte curta demais (esta ou a anterior) junta com a vizinha.
    if (
      anterior &&
      (parte.texto.length < DIVISAO.MIN_POR_PARTE || anterior.texto.length < DIVISAO.MIN_POR_PARTE)
    ) {
      anterior.texto = `${anterior.texto}${parte.separador}${parte.texto}`;
    } else {
      partes.push(parte);
    }
  }

  return partes.length > 1 ? partes.map((parte) => parte.texto) : [texto];
}

/**
 * Quantas partes cabem sem chegar perto da pausa do anti-loop (S1-C11) nem do teto diário: as
 * mensagens do bot já contadas nas janelas, somadas às partes, ficam até a fração do limite.
 *
 * @param {{ curta: number, longa: number, dia: number }} contagem  mensagens do bot na conversa
 * @returns {number}  1 = não divide
 */
export function partesQueCabem(contagem) {
  if (contagem.dia >= DIVISAO.MAX_MENSAGENS_DO_BOT_NO_DIA) {
    return 1;
  }

  const folgaCurta =
    Math.floor(LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_CURTA * DIVISAO.FRACAO_DO_LIMITE_DO_LOOP) -
    contagem.curta;
  const folgaLonga =
    Math.floor(LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_LONGA * DIVISAO.FRACAO_DO_LIMITE_DO_LOOP) -
    contagem.longa;
  const folgaDoDia = DIVISAO.MAX_MENSAGENS_DO_BOT_NO_DIA - contagem.dia;

  return Math.max(1, Math.min(DIVISAO.MAX_PARTES, folgaCurta, folgaLonga, folgaDoDia));
}

/**
 * Espera antes de mandar a parte seguinte: parece alguém digitando (mais texto, mais tempo).
 *
 * @param {string} parteSeguinte
 * @returns {number}  milissegundos
 */
export function intervaloAntesDaParte(parteSeguinte) {
  const bruto =
    DIVISAO.INTERVALO_BASE_MS + parteSeguinte.length * DIVISAO.INTERVALO_POR_CARACTERE_MS;

  return Math.min(DIVISAO.INTERVALO_MAX_MS, Math.max(DIVISAO.INTERVALO_MIN_MS, bruto));
}
