/**
 * @file Decodificação de texto puro (TXT) e limpeza do texto extraído de qualquer tipo:
 * UTF-8 (com ou sem BOM), UTF-16 com BOM e, na falta, Windows-1252.
 */
import { TextDecoder } from 'node:util';

import { MOTIVOS_DE_ERRO } from '../constants.js';
import { BOMS, CARACTERES_REMOVIDOS } from './constants.js';
import { ErroDeExtracao } from './erro.js';

const BYTE_NULO = 0;
const HEXADECIMAL = 16;
/** As faixas de `CARACTERES_REMOVIDOS` numa classe de regex (montada, não escrita à mão). */
const REMOVIDOS = new RegExp(
  `[${CARACTERES_REMOVIDOS.map(
    ([inicio, fim]) => `\\u{${inicio.toString(HEXADECIMAL)}}-\\u{${fim.toString(HEXADECIMAL)}}`,
  ).join('')}]`,
  'gu',
);

/** @param {Uint8Array} bytes @param {readonly number[]} prefixo */
const comeca = (bytes, prefixo) => prefixo.every((byte, indice) => bytes[indice] === byte);

/**
 * Bytes de um TXT em texto. Byte nulo fora de UTF-16 indica binário (`arquivo_corrompido`).
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function decodificarTexto(bytes) {
  if (comeca(bytes, BOMS.UTF16_LE)) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(BOMS.UTF16_LE.length));
  }

  if (comeca(bytes, BOMS.UTF16_BE)) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(BOMS.UTF16_BE.length));
  }

  if (bytes.includes(BYTE_NULO)) {
    throw new ErroDeExtracao(MOTIVOS_DE_ERRO.ARQUIVO_CORROMPIDO);
  }

  const corpo = comeca(bytes, BOMS.UTF8) ? bytes.subarray(BOMS.UTF8.length) : bytes;

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(corpo);
  } catch {
    // Não é UTF-8 válido: o comum no Brasil é o Windows-1252 (Latin-1 do Windows).
    return new TextDecoder('windows-1252').decode(corpo);
  }
}

/**
 * Normaliza o texto extraído: NFC, quebras de linha `\n`, sem caractere de controle nem
 * invisível de formatação (que também servem para esconder instrução no documento).
 *
 * @param {string} texto
 */
export function limparTexto(texto) {
  return texto.normalize('NFC').replace(/\r\n?/g, '\n').replace(REMOVIDOS, '');
}

/**
 * O caractere sai do texto?
 *
 * @param {number} codigo
 */
export function removido(codigo) {
  return CARACTERES_REMOVIDOS.some(([inicio, fim]) => codigo >= inicio && codigo <= fim);
}
