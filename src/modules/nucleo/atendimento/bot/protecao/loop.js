/**
 * @file Detecção do loop do bot (S1-C11, SEG-15): respostas demais na conversa numa janela de
 * tempo, eco das respostas do bot e a mesma mensagem recebida várias vezes (outro bot ou
 * resposta automática do outro lado). Função pura.
 */
import { LIMITES_DO_LOOP, MOTIVOS_DO_LOOP } from './constants.js';

/**
 * @typedef {object} SinaisDoLoop
 * @property {string | null} textoAtual  a mensagem recebida desta rodada
 * @property {number} respostasNaJanelaCurta  respostas entregues pelo bot na janela curta
 * @property {number} respostasNaJanelaLonga  idem, na janela longa
 * @property {(string | null)[]} ultimasRespostasDoBot  as mais recentes primeiro
 * @property {(string | null)[]} entradasRecentes  recebidas na janela longa, com a atual
 */

/**
 * Texto comparável: minúsculo, sem acento, só letras e números, espaços simples.
 *
 * @param {string | null | undefined} texto
 */
export function normalizarParaComparar(texto) {
  if (typeof texto !== 'string') {
    return '';
  }

  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Por que o bot deve parar nesta conversa; `null` se pode seguir. A ordem é a do mais
 * objetivo para o mais heurístico.
 *
 * @param {SinaisDoLoop} sinais
 * @returns {string | null}  um de `MOTIVOS_DO_LOOP`
 */
export function detectarLoop(sinais) {
  if (
    sinais.respostasNaJanelaCurta >= LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_CURTA ||
    sinais.respostasNaJanelaLonga >= LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_LONGA
  ) {
    return MOTIVOS_DO_LOOP.LIMITE_DE_RESPOSTAS;
  }

  const atual = normalizarParaComparar(sinais.textoAtual);

  if (atual.length < LIMITES_DO_LOOP.MIN_CARACTERES) {
    return null;
  }

  const eco = sinais.ultimasRespostasDoBot
    .slice(0, LIMITES_DO_LOOP.RESPOSTAS_COMPARADAS)
    .some((resposta) => normalizarParaComparar(resposta) === atual);

  if (eco) {
    return MOTIVOS_DO_LOOP.ECO;
  }

  const iguais = sinais.entradasRecentes.filter(
    (entrada) => normalizarParaComparar(entrada) === atual,
  ).length;

  return iguais >= LIMITES_DO_LOOP.REPETICOES ? MOTIVOS_DO_LOOP.REPETICAO : null;
}
