/**
 * @file A pergunta do cliente vira consulta (S2-C03): normaliza (sem acento, minúsculo, sem
 * pontuação, tamanho limitado), decide se é trivial (saudação, "ok", curta demais) e monta a
 * busca textual (OR de termos só com letras e dígitos, segura para `to_tsquery`). Funções puras.
 */
import { CONSULTA, MENSAGENS_TRIVIAIS } from './constants.js';

/**
 * Sem acento, minúsculo, só letras e dígitos separados por um espaço, até
 * `CONSULTA.CARACTERES_MAXIMOS`. Texto ausente: `''`.
 *
 * @param {unknown} texto
 * @returns {string}
 */
export function normalizarPergunta(texto) {
  if (typeof texto !== 'string') {
    return '';
  }

  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
    .slice(0, CONSULTA.CARACTERES_MAXIMOS)
    .trim();
}

/**
 * Pergunta que não justifica busca (nem custo de embedding): vazia, curta demais ou só
 * saudação, confirmação ou agradecimento.
 *
 * @param {string} normalizada  o retorno de `normalizarPergunta`
 */
export function perguntaTrivial(normalizada) {
  return (
    normalizada.length < CONSULTA.CARACTERES_MINIMOS ||
    MENSAGENS_TRIVIAIS.has(normalizada) ||
    termosDaBusca(normalizada).length === 0
  );
}

/**
 * Os termos da busca textual, sem repetição, na ordem em que aparecem.
 *
 * @param {string} normalizada
 * @returns {string[]}
 */
export function termosDaBusca(normalizada) {
  const termos = normalizada
    .split(' ')
    .filter((termo) => termo.length >= CONSULTA.TERMO_MINIMO && !MENSAGENS_TRIVIAIS.has(termo));

  return [...new Set(termos)].slice(0, CONSULTA.TERMOS_MAXIMOS);
}

/**
 * A expressão do `to_tsquery('portuguese', ...)`: os termos com OR. Só `[a-z0-9]` e `|`, então
 * nenhuma entrada do cliente muda a sintaxe (o valor ainda vai como parâmetro). Sem termo: `null`.
 *
 * @param {string} normalizada
 * @returns {string | null}
 */
export function consultaTextual(normalizada) {
  const termos = termosDaBusca(normalizada);

  return termos.length > 0 ? termos.join(' | ') : null;
}
