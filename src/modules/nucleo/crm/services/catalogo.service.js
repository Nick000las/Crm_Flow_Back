/**
 * @file SERVICE: catálogo de produtos e serviços (CAT-01, docs/produto/crm-catalogo.md). A flag
 * `crm.catalogo` e o papel são conferidos no controller. Aqui ficam a regra do preço, o nome
 * único e o formato da resposta, o mesmo `ItemDoCatalogo` do `listarCatalogo` (C3 v2).
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  atualizarItem,
  buscarItem,
  buscarItemPorNome,
  criarItem as criarItemRepository,
  listarItens as listarItensRepository,
  removerItem as removerItemRepository,
} from '../adapters/crm-catalogo.repository.js';
import { LIMITES_CATALOGO } from '../constants.js';
import { estruturaParaOBot } from './catalogo-estruturado-formato.service.js';

/**
 * @typedef {object} ItemDoCatalogo
 * @property {string} id
 * @property {string} nome
 * @property {string | null} descricao
 * @property {{ centavos: number, aPartirDe: boolean } | null} preco  `null` = sob consulta
 * @property {boolean} ativo
 * @property {string} criadoEm
 * @property {string} atualizadoEm
 */

/**
 * @param {import('../adapters/crm-catalogo.repository.js').ItemRow} linha
 * @returns {ItemDoCatalogo}
 */
export function formatarItem(linha) {
  return {
    id: linha.id,
    nome: linha.nome,
    descricao: linha.descricao,
    preco:
      linha.preco_centavos === null
        ? null
        : { centavos: linha.preco_centavos, aPartirDe: linha.a_partir_de },
    ativo: linha.ativo,
    criadoEm: new Date(linha.created_at).toISOString(),
    atualizadoEm: new Date(linha.updated_at).toISOString(),
  };
}

function erroItemNaoEncontrado() {
  return new AppError({
    statusCode: HTTP_STATUS.NOT_FOUND,
    code: ERROR_CODES.RESOURCE_NOT_FOUND,
    message: 'Item do catálogo não encontrado',
  });
}

async function garantirNomeLivre(tenantId, nome, exceto = null) {
  if (await buscarItemPorNome(tenantId, nome, exceto)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: 'Já existe um item com esse nome',
      fields: { nome: ['Já existe um item com esse nome'] },
    });
  }
}

/**
 * Os itens por nome, no máximo `limite`; `truncado` diz se havia mais.
 *
 * @param {string} tenantId
 * @param {{ busca?: string, ativo?: boolean, limite?: number }} [filtro]
 * @returns {Promise<{ itens: ItemDoCatalogo[], truncado: boolean }>}
 */
export async function listarItens(tenantId, { busca, ativo, limite } = {}) {
  const teto = limite ?? LIMITES_CATALOGO.LIMITE_PADRAO;
  const linhas = await listarItensRepository(tenantId, { busca, ativo, limite: teto });

  return { itens: linhas.slice(0, teto).map(formatarItem), truncado: linhas.length > teto };
}

/**
 * A lista do `listarCatalogo` (C3, bot): o item do C3 v2 mais o que o catálogo estruturado tem
 * preenchido (S2-AJ02: composição, prazo, preço especial vigente no lugar do preço).
 *
 * @param {string} tenantId
 * @param {{ busca?: string, ativo?: boolean, limite?: number }} [filtro]
 * @returns {Promise<{ itens: (ItemDoCatalogo & Record<string, unknown>)[], truncado: boolean }>}
 */
export async function listarItensParaOBot(tenantId, { busca, ativo, limite } = {}) {
  const teto = limite ?? LIMITES_CATALOGO.LIMITE_PADRAO;
  const linhas = await listarItensRepository(tenantId, { busca, ativo, limite: teto });
  const agora = new Date();

  return {
    itens: linhas
      .slice(0, teto)
      .map((linha) => ({ ...formatarItem(linha), ...estruturaParaOBot(linha, agora) })),
    truncado: linhas.length > teto,
  };
}

/**
 * @param {string} tenantId
 * @param {string} itemId
 * @returns {Promise<ItemDoCatalogo>}
 */
export async function obterItem(tenantId, itemId) {
  const linha = await buscarItem(tenantId, itemId);

  if (!linha) {
    throw erroItemNaoEncontrado();
  }

  return formatarItem(linha);
}

/**
 * @param {string} tenantId
 * @param {{ nome: string, descricao: string | null,
 *   preco: { centavos: number, aPartirDe: boolean } | null, ativo: boolean }} dados
 * @returns {Promise<ItemDoCatalogo>}
 */
export async function criarItem(tenantId, { nome, descricao, preco, ativo }) {
  await garantirNomeLivre(tenantId, nome);

  const linha = await criarItemRepository(tenantId, {
    nome,
    descricao,
    precoCentavos: preco ? preco.centavos : null,
    aPartirDe: preco ? preco.aPartirDe : false,
    ativo,
  });

  return formatarItem(linha);
}

/**
 * Altera só o que veio. `preco: null` volta o item para "sob consulta".
 *
 * @param {string} tenantId
 * @param {string} itemId
 * @param {{ nome?: string, descricao?: string | null,
 *   preco?: { centavos: number, aPartirDe: boolean } | null, ativo?: boolean }} mudancas
 * @returns {Promise<ItemDoCatalogo>}
 */
export async function editarItem(tenantId, itemId, mudancas) {
  const atual = await buscarItem(tenantId, itemId);

  if (!atual) {
    throw erroItemNaoEncontrado();
  }

  const nome = mudancas.nome ?? atual.nome;

  if (nome !== atual.nome) {
    await garantirNomeLivre(tenantId, nome, itemId);
  }

  const preco = mudancas.preco === undefined ? formatarItem(atual).preco : mudancas.preco;

  const linha = await atualizarItem(tenantId, itemId, {
    nome,
    descricao: mudancas.descricao === undefined ? atual.descricao : mudancas.descricao,
    precoCentavos: preco ? preco.centavos : null,
    aPartirDe: preco ? preco.aPartirDe : false,
    ativo: mudancas.ativo ?? atual.ativo,
  });

  return formatarItem(linha ?? (await buscarItem(tenantId, itemId)));
}

/**
 * @param {string} tenantId
 * @param {string} itemId
 * @returns {Promise<{ removido: true }>}
 */
export async function excluirItem(tenantId, itemId) {
  if (!(await removerItemRepository(tenantId, itemId))) {
    throw erroItemNaoEncontrado();
  }

  return { removido: true };
}
