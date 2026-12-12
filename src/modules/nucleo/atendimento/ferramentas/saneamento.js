/**
 * @file Saneamento do que entra na auditoria das ferramentas (S2-A01, C13): mede o tamanho do
 * JSON e reduz entrada e saída a um retrato seguro (documentos e cartão mascarados, textos
 * cortados, profundidade e número de itens limitados). Funções puras.
 */
import { Buffer } from 'node:buffer';

import { mascararDadosSensiveis } from '../bot/protecao/mascarar.js';
import { LIMITES_DAS_FERRAMENTAS } from './constants.js';

const L = LIMITES_DAS_FERRAMENTAS;
const MARCA_DE_CORTE = '…';

/**
 * Bytes do valor serializado em JSON; `Infinity` se não serializa (ciclo, BigInt).
 *
 * @param {unknown} valor
 */
export function bytesDoJson(valor) {
  try {
    const texto = JSON.stringify(valor);

    return texto === undefined ? 0 : Buffer.byteLength(texto, 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** @param {string} texto */
function textoSeguro(texto) {
  const mascarado = /** @type {string} */ (mascararDadosSensiveis(texto));

  return mascarado.length > L.TEXTO_NA_AUDITORIA
    ? `${mascarado.slice(0, L.TEXTO_NA_AUDITORIA)}${MARCA_DE_CORTE}`
    : mascarado;
}

/**
 * Retrato seguro do valor para a auditoria. Texto mascarado e cortado, número e booleano como
 * estão, objeto e lista até a profundidade e o número de itens do limite; o resto vira `null`.
 *
 * @param {unknown} valor
 * @param {number} [nivel]
 * @returns {unknown}
 */
export function sanearParaAuditoria(valor, nivel = 0) {
  if (valor === null || valor === undefined) {
    return null;
  }

  if (typeof valor === 'string') {
    return textoSeguro(valor);
  }

  if (typeof valor === 'number') {
    return Number.isFinite(valor) ? valor : null;
  }

  if (typeof valor === 'boolean') {
    return valor;
  }

  if (nivel >= L.PROFUNDIDADE_NA_AUDITORIA) {
    return null;
  }

  if (Array.isArray(valor)) {
    return valor.slice(0, L.ITENS_NA_AUDITORIA).map((item) => sanearParaAuditoria(item, nivel + 1));
  }

  if (valor instanceof Date) {
    return Number.isNaN(valor.getTime()) ? null : valor.toISOString();
  }

  if (typeof valor === 'object') {
    return Object.fromEntries(
      Object.entries(valor)
        .slice(0, L.ITENS_NA_AUDITORIA)
        .map(([chave, item]) => [textoSeguro(chave), sanearParaAuditoria(item, nivel + 1)]),
    );
  }

  return null;
}

/**
 * O nome pedido pelo modelo, reduzido ao formato de código (para a auditoria de um pedido com
 * nome desconhecido). Nunca devolve vazio.
 *
 * @param {unknown} nome
 */
export function nomeParaAuditoria(nome) {
  const limpo =
    typeof nome === 'string'
      ? nome
          .toLowerCase()
          .replace(/[^a-z0-9_]/g, '_')
          .slice(0, L.NOME_MAXIMO)
      : '';

  return /^[a-z]/.test(limpo) ? limpo : `x_${limpo}`.slice(0, L.NOME_MAXIMO);
}
