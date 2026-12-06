/**
 * @file Limites do catálogo de produtos e serviços (CAT-01, migration 0090).
 */

/** Limites do catálogo: o tamanho do nome e do preço seguem as colunas da `0090`. */
export const LIMITES_CATALOGO = Object.freeze({
  NOME_MAXIMO: 120,
  DESCRICAO_MAXIMA: 2000,
  /** `INTEGER` do Postgres: o maior valor que cabe em `preco_centavos`. */
  PRECO_MAXIMO_CENTAVOS: 2_147_483_647,
  /** Tamanho da lista: o mesmo padrão e teto do `listarCatalogo` (C3 v2). */
  LIMITE_PADRAO: 200,
  LIMITE_MAXIMO: 200,
  BUSCA_MAXIMA: 120,
});
