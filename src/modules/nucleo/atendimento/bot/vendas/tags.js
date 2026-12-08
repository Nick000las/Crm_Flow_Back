/**
 * @file Tags automáticas do bot (S1-B09, CRM-05): as linhas do pedido ao modelo com as tags que
 * o CRM deixa o BOT aplicar e a leitura do campo `tags` do JSON da resposta. O modelo só escolhe
 * dentre as tags listadas; nada é criado. Funções puras: nada aqui grava.
 */
import { LIMITES_DE_VENDAS } from './constants.js';

/**
 * @typedef {{ chave: string, rotulo: string }} TagDoBot  uma tag ativa que o BOT pode aplicar
 *   (C3 v2 `listarTagsDoBot`)
 */

/** Situações da pessoa (C3 `lerContextoPessoa`) em que o bot não grava. */
const SITUACOES_SEM_TAG = Object.freeze(['arquivada', 'anonimizada']);

/**
 * As linhas do prompt de sistema com as tags que o bot pode aplicar. Sem tags: nenhuma linha (o
 * modelo nem fica sabendo do campo).
 *
 * @param {TagDoBot[]} tags
 * @returns {string[]}
 */
export function linhasDasTags(tags) {
  if (tags.length === 0) {
    return [];
  }

  return [
    '',
    'Tags do cadastro que você pode aplicar ao cliente (chave: nome):',
    ...tags
      .slice(0, LIMITES_DE_VENDAS.TAGS_NO_PEDIDO)
      .map((tag) => `- ${tag.chave}: ${tag.rotulo}`),
  ];
}

/**
 * A linha dos extras do JSON que pede as tags. Sem tags: nenhuma.
 *
 * @param {TagDoBot[]} tags
 * @returns {string[]}
 */
export function pedidoDasTags(tags) {
  if (tags.length === 0) {
    return [];
  }

  return [
    '"tags": ["chave"] só com chaves da lista de tags acima e só quando a conversa deixar claro',
    '  que a tag vale para o cliente (nunca invente tag nem deduza além do que ele disse).',
  ];
}

/**
 * As tags que o modelo propôs, já como chaves da lista (casa pela chave ou pelo nome, sem
 * diferenciar maiúscula). Fora da lista, repetida ou acima do teto por rodada: descartada.
 *
 * @param {unknown} pedidas  o `tags` do JSON do modelo
 * @param {TagDoBot[]} tags  as que foram no pedido
 * @returns {string[]}
 */
export function tagsPropostas(pedidas, tags) {
  if (!Array.isArray(pedidas) || tags.length === 0) {
    return [];
  }

  const oferecidas = tags.slice(0, LIMITES_DE_VENDAS.TAGS_NO_PEDIDO);
  /** @type {string[]} */
  const chaves = [];

  for (const pedida of pedidas) {
    if (typeof pedida !== 'string') {
      continue;
    }

    const procurada = pedida.trim().toLowerCase();
    const tag = oferecidas.find(
      (item) =>
        item.chave.toLowerCase() === procurada || item.rotulo.trim().toLowerCase() === procurada,
    );

    if (tag && !chaves.includes(tag.chave) && chaves.length < LIMITES_DE_VENDAS.TAGS_POR_RODADA) {
      chaves.push(tag.chave);
    }
  }

  return chaves;
}

/**
 * Pode propor tag para esta pessoa? Só com pessoa ligada e que aceita escrita do bot: arquivada
 * e anonimizada ficam de fora (o CRM recusaria; S1-B11).
 *
 * @param {{ situacao?: string | null } | null | undefined} pessoa
 */
export function pessoaAceitaTags(pessoa) {
  return Boolean(pessoa) && !SITUACOES_SEM_TAG.includes(/** @type {any} */ (pessoa).situacao);
}
