/**
 * @file Números fixos da extração de texto: BOMs, campos do ZIP e faixas de caracteres
 * invisíveis que a limpeza tira do texto extraído.
 */

export const BOMS = Object.freeze({
  UTF8: Object.freeze([0xef, 0xbb, 0xbf]),
  UTF16_LE: Object.freeze([0xff, 0xfe]),
  UTF16_BE: Object.freeze([0xfe, 0xff]),
});

/** Posições dos campos (bytes) no fim do diretório, na entrada central e no cabeçalho local. */
export const CAMPOS_DO_ZIP = Object.freeze({
  FIM_TOTAL: 10,
  FIM_INICIO: 16,
  CENTRAL_FLAGS: 8,
  CENTRAL_METODO: 10,
  CENTRAL_COMPRIMIDO: 20,
  CENTRAL_DESCOMPRIMIDO: 24,
  CENTRAL_NOME: 28,
  CENTRAL_EXTRA: 30,
  CENTRAL_COMENTARIO: 32,
  CENTRAL_LOCAL: 42,
  LOCAL_NOME: 26,
  LOCAL_EXTRA: 28,
});

/**
 * Caracteres que saem do texto: controles (menos tabulação e quebra de linha), DEL e os
 * invisíveis de formatação (largura zero, marcas e isolamentos de direção, BOM), que também
 * servem para esconder instrução dentro do documento. Faixas `[inicio, fim]` de code points.
 */
export const CARACTERES_REMOVIDOS = Object.freeze([
  [0x00, 0x08],
  [0x0b, 0x0c],
  [0x0e, 0x1f],
  [0x7f, 0x7f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
]);

/** Caracteres proibidos em nome de arquivo (além dos removidos acima). */
export const PROIBIDOS_NO_NOME = Object.freeze(['<', '>', ':', '"', '/', '\\', '|', '?', '*']);

/** Comprimento do prefixo de entidade numérica hexadecimal (`#x`). */
export const PREFIXO_HEXADECIMAL = 2;
