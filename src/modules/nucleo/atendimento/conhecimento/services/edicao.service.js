/**
 * @file Regra da edição da FAQ e dos dados fixos: valida os limites, grava e invalida o cache do contexto.
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  atualizarDadoFixo,
  atualizarFaq,
  excluirDadoFixo,
  excluirFaq,
  inserirDadoFixo,
  inserirFaq,
  listarDadosFixos,
  listarFaq,
} from '../adapters/edicao.repository.js';
import { LIMITES_DO_CONTEXTO } from '../constants.js';
import { invalidarContextoDoNegocio } from '../contexto.service.js';
import {
  validarDadoFixo,
  validarItemDaFaq,
  validarQuantidadeDaFaq,
  validarQuantidadeDeDadosFixos,
  validarTamanhoDoContexto,
} from '../limites.validacao.js';

const MENSAGEM_FAQ_NAO_ENCONTRADA = 'Pergunta não encontrada';
const MENSAGEM_DADO_NAO_ENCONTRADO = 'Dado não encontrado';

/**
 * Só o que o bot enxerga (FAQ ativa e dados fixos) conta para o teto de 48 KB.
 *
 * @param {import('../adapters/edicao.repository.js').ItemDaFaq[]} faq
 * @param {import('../adapters/edicao.repository.js').DadoFixo[]} dadosFixos
 */
function validarTamanho(faq, dadosFixos) {
  validarTamanhoDoContexto({
    faq: faq.filter((item) => item.ativo).map(({ pergunta, resposta }) => ({ pergunta, resposta })),
    dadosFixos: dadosFixos.map(({ rotulo, valor }) => ({ rotulo, valor })),
  });
}

/**
 * @param {string} tenantId
 * @returns {Promise<{
 *   faq: import('../adapters/edicao.repository.js').ItemDaFaq[],
 *   dadosFixos: import('../adapters/edicao.repository.js').DadoFixo[],
 *   limites: typeof LIMITES_DO_CONTEXTO,
 * }>}
 */
export async function obterBaseParaEdicao(tenantId) {
  const [faq, dadosFixos] = await Promise.all([listarFaq(tenantId), listarDadosFixos(tenantId)]);

  return { faq, dadosFixos, limites: LIMITES_DO_CONTEXTO };
}

/**
 * Valida a FAQ como ficaria depois da gravação (`itens` já com a mudança).
 *
 * @param {string} tenantId
 * @param {import('../adapters/edicao.repository.js').ItemDaFaq[]} itens
 */
async function validarFaqResultante(tenantId, itens) {
  validarQuantidadeDaFaq(itens.filter((item) => item.ativo).length);
  validarTamanho(itens, await listarDadosFixos(tenantId));
}

/**
 * @param {string} tenantId
 * @param {{ pergunta: string, resposta: string, ativo: boolean }} dados
 */
export async function criarItemDaFaq(tenantId, dados) {
  validarItemDaFaq(dados);
  await validarFaqResultante(tenantId, [...(await listarFaq(tenantId)), { id: '', ...dados }]);

  const item = await inserirFaq(tenantId, dados);

  await invalidarContextoDoNegocio(tenantId);

  return item;
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ pergunta: string, resposta: string, ativo: boolean }} dados
 */
export async function editarItemDaFaq(tenantId, id, dados) {
  validarItemDaFaq(dados);

  const atuais = await listarFaq(tenantId);

  if (!atuais.some((item) => item.id === id)) {
    throw erroNaoEncontrado(MENSAGEM_FAQ_NAO_ENCONTRADA);
  }

  await validarFaqResultante(
    tenantId,
    atuais.map((item) => (item.id === id ? { id, ...dados } : item)),
  );

  const item = await atualizarFaq(tenantId, id, dados);

  if (!item) {
    throw erroNaoEncontrado(MENSAGEM_FAQ_NAO_ENCONTRADA);
  }

  await invalidarContextoDoNegocio(tenantId);

  return item;
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
export async function removerItemDaFaq(tenantId, id) {
  if (!(await excluirFaq(tenantId, id))) {
    throw erroNaoEncontrado(MENSAGEM_FAQ_NAO_ENCONTRADA);
  }

  await invalidarContextoDoNegocio(tenantId);
}

/**
 * @param {string} tenantId
 * @param {import('../adapters/edicao.repository.js').DadoFixo[]} itens
 */
async function validarDadosResultantes(tenantId, itens) {
  validarQuantidadeDeDadosFixos(itens.length);
  validarTamanho(await listarFaq(tenantId), itens);
}

/**
 * @param {string} tenantId
 * @param {{ rotulo: string, valor: string }} dados
 */
export async function criarDadoFixo(tenantId, dados) {
  validarDadoFixo(dados);

  await validarDadosResultantes(tenantId, [
    ...(await listarDadosFixos(tenantId)),
    { id: '', ...dados },
  ]);

  const item = await inserirDadoFixo(tenantId, dados);

  await invalidarContextoDoNegocio(tenantId);

  return item;
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ rotulo: string, valor: string }} dados
 */
export async function editarDadoFixo(tenantId, id, dados) {
  validarDadoFixo(dados);

  const atuais = await listarDadosFixos(tenantId);

  if (!atuais.some((item) => item.id === id)) {
    throw erroNaoEncontrado(MENSAGEM_DADO_NAO_ENCONTRADO);
  }

  await validarDadosResultantes(
    tenantId,
    atuais.map((item) => (item.id === id ? { id, ...dados } : item)),
  );

  const item = await atualizarDadoFixo(tenantId, id, dados);

  if (!item) {
    throw erroNaoEncontrado(MENSAGEM_DADO_NAO_ENCONTRADO);
  }

  await invalidarContextoDoNegocio(tenantId);

  return item;
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
export async function removerDadoFixo(tenantId, id) {
  if (!(await excluirDadoFixo(tenantId, id))) {
    throw erroNaoEncontrado(MENSAGEM_DADO_NAO_ENCONTRADO);
  }

  await invalidarContextoDoNegocio(tenantId);
}
