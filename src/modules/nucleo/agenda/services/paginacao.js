/**
 * @file Monta a página de resposta das listas da agenda (`itens`, `total`, `pagina`,
 * `porPagina`) a partir das linhas com `total` do repository.
 */

/**
 * @template R, T
 * @param {(R & { total: number })[]} linhas  a página lida, cada linha com o total do filtro
 * @param {{ pagina: number, porPagina: number }} paginacao
 * @param {(linha: R) => T} formatar
 * @returns {{ itens: T[], total: number, pagina: number, porPagina: number }}
 */
export function montarPagina(linhas, { pagina, porPagina }, formatar) {
  return {
    itens: linhas.map(formatar),
    total: linhas.length > 0 ? linhas[0].total : 0,
    pagina,
    porPagina,
  };
}

/** O deslocamento (OFFSET) da página, que começa em 1. */
export function deslocamentoDaPagina({ pagina, porPagina }) {
  return (pagina - 1) * porPagina;
}
