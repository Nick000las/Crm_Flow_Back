/**
 * @file Busca nas conversas do inbox (S2-G04): normalização do texto digitado (minúsculas, sem
 * acento, igual ao índice das mensagens da migration 0197) e montagem do trecho destacado. O trecho
 * sai em SEGMENTOS `{ texto, destaque }`, nunca em HTML: o front só escolhe o realce, então não há
 * o que injetar. Funções puras.
 */

import { LIMITES_DA_BUSCA } from './constants.js';

/** Mesmo mapa do `translate` do índice (migration 0197): letra com acento vira a sem acento. */
const COM_ACENTO = 'áàâãäåéèêëíìîïóòôõöúùûüçñ';
const SEM_ACENTO = 'aaaaaaeeeeiiiiooooouuuucn';

const RETICENCIAS = '…';

/**
 * Minúsculas e sem acento, caractere a caractere: o resultado tem o MESMO comprimento do texto
 * (as posições valem no original, que é onde o trecho é cortado).
 *
 * @param {string} texto
 * @returns {string}
 */
export function normalizarTexto(texto) {
  let saida = '';

  for (const letra of texto) {
    const minuscula = letra.toLowerCase();
    const base = minuscula.length === letra.length ? minuscula : letra;
    const posicao = COM_ACENTO.indexOf(base);

    saida += posicao >= 0 ? SEM_ACENTO[posicao] : base;
  }

  return saida;
}

/**
 * O que a consulta usa a partir do texto digitado.
 *
 * - `termos`: palavras normalizadas (só letras e números), sem repetição;
 * - `tsquery`: `to_tsquery('portuguese', ...)` com prefixo (`ola:* & mund:*`), só com `[a-z0-9]`, então
 *   nada do que o usuário digita vira operador;
 * - `digitos`: só os dígitos, para casar telefone (nulo se o texto tem letras ou poucos dígitos).
 *
 * @param {string} texto
 * @returns {{ termos: string[], tsquery: string | null, digitos: string | null }}
 */
export function prepararBusca(texto) {
  const termos = [
    ...new Set(
      normalizarTexto(texto)
        .split(/[^a-z0-9]+/)
        .filter(Boolean),
    ),
  ].slice(0, LIMITES_DA_BUSCA.TERMOS_MAXIMOS);
  const digitos = texto.replace(/\D/g, '');
  const soNumeros = !/[a-z]/i.test(normalizarTexto(texto));

  return {
    termos,
    tsquery: termos.length ? termos.map((termo) => `${termo}:*`).join(' & ') : null,
    digitos: soNumeros && digitos.length >= LIMITES_DA_BUSCA.DIGITOS_MINIMOS ? digitos : null,
  };
}

/**
 * Faixas `[inicio, fim)` do texto que casam com algum termo. Termo que não aparece inteiro perde
 * letras do fim até o radical mínimo ("casas" acha "casa"), como o radical do português na busca.
 *
 * @param {string} normalizado
 * @param {string[]} termos
 * @returns {[number, number][]}
 */
function faixasDosAcertos(normalizado, termos) {
  /** @type {[number, number][]} */
  const faixas = [];

  for (const termo of termos) {
    for (
      let tamanho = termo.length;
      tamanho >= Math.min(LIMITES_DA_BUSCA.RADICAL_MINIMO, termo.length);
      tamanho -= 1
    ) {
      const pedaco = termo.slice(0, tamanho);
      let inicio = normalizado.indexOf(pedaco);

      if (inicio < 0) {
        continue;
      }

      while (inicio >= 0) {
        faixas.push([inicio, inicio + pedaco.length]);
        inicio = normalizado.indexOf(pedaco, inicio + pedaco.length);
      }

      break;
    }
  }

  faixas.sort((a, b) => a[0] - b[0]);

  /** @type {[number, number][]} */
  const unidas = [];

  for (const faixa of faixas) {
    const ultima = unidas[unidas.length - 1];

    if (ultima && faixa[0] <= ultima[1]) {
      ultima[1] = Math.max(ultima[1], faixa[1]);
    } else {
      unidas.push([...faixa]);
    }
  }

  return unidas;
}

/**
 * O texto cortado em volta do primeiro acerto, em segmentos `{ texto, destaque }`. Sem acerto, o
 * começo do texto, sem destaque. `achou` diz se algum termo casou.
 *
 * @param {string | null | undefined} texto
 * @param {string[]} termos
 * @returns {{ achou: boolean, segmentos: { texto: string, destaque: boolean }[] }}
 */
export function montarTrecho(texto, termos) {
  const original = String(texto ?? '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!original.trim()) {
    return { achou: false, segmentos: [] };
  }

  const faixas = faixasDosAcertos(normalizarTexto(original), termos);
  const primeiro = faixas[0]?.[0] ?? 0;
  const inicio = faixas.length ? Math.max(0, primeiro - LIMITES_DA_BUSCA.ANTES_DO_ACERTO) : 0;
  const fim = Math.min(original.length, inicio + LIMITES_DA_BUSCA.TRECHO);
  const segmentos = [];
  let cursor = inicio;

  if (inicio > 0) {
    segmentos.push({ texto: RETICENCIAS, destaque: false });
  }

  for (const [de, ate] of faixas) {
    if (ate <= inicio || de >= fim) {
      continue;
    }

    const aqui = Math.max(de, inicio);
    const acabaEm = Math.min(ate, fim);

    if (aqui > cursor) {
      segmentos.push({ texto: original.slice(cursor, aqui), destaque: false });
    }

    segmentos.push({ texto: original.slice(aqui, acabaEm), destaque: true });
    cursor = acabaEm;
  }

  if (cursor < fim) {
    segmentos.push({ texto: original.slice(cursor, fim), destaque: false });
  }

  if (fim < original.length) {
    segmentos.push({ texto: RETICENCIAS, destaque: false });
  }

  return { achou: faixas.length > 0, segmentos };
}
