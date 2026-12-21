/**
 * @file Casos de uso dos cadastros do financeiro (M7.1): categorias (padrão + do tenant,
 * renomear, arquivar) e contas com saldo inicial e saldo atual.
 */
import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';

import * as repositorio from '../adapters/cadastros.repository.js';
import { MENSAGENS, TIPO_DA_NATUREZA } from '../constants.js';

/**
 * @param {string} tenantId
 * @param {{ incluirArquivadas?: boolean }} filtro
 */
export function listarCategorias(tenantId, filtro) {
  return repositorio.listarCategorias(tenantId, filtro);
}

/**
 * @param {string} tenantId
 * @param {{ tipo: string, nome: string }} dados
 */
export async function criarCategoria(tenantId, dados) {
  const categoria = await repositorio.criarCategoria(tenantId, dados);

  if (!categoria) {
    throw erroDeConflito('nome', MENSAGENS.CATEGORIA_REPETIDA);
  }

  return categoria;
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome?: string, arquivada?: boolean }} dados
 */
export async function editarCategoria(tenantId, id, dados) {
  if (dados.arquivada && (await repositorio.buscarCategoria(tenantId, id))?.exigeDetalhe) {
    throw erroDeConflito('arquivada', MENSAGENS.OUTRO_NAO_ARQUIVA);
  }

  const resultado = await repositorio.editarCategoria(tenantId, id, dados);

  if (!resultado) {
    throw erroNaoEncontrado(MENSAGENS.CATEGORIA_NAO_ENCONTRADA);
  }

  if (resultado.conflito) {
    throw erroDeConflito('nome', MENSAGENS.CATEGORIA_REPETIDA);
  }

  return resultado.categoria;
}

/**
 * A categoria pode entrar no lançamento: existe, não está arquivada e casa com a natureza. Na
 * categoria "Outro", o texto livre é obrigatório; nas outras, não cabe. Devolve o texto a gravar.
 *
 * @param {string} tenantId
 * @param {{ categoriaId: string, detalhe: string | null | undefined }} escolha
 * @param {string} natureza
 * @returns {Promise<string | null>}
 */
export async function conferirCategoria(tenantId, { categoriaId, detalhe }, natureza) {
  const categoria = await repositorio.buscarCategoria(tenantId, categoriaId);

  if (!categoria || categoria.arquivada) {
    throw erroDeValidacao('categoriaId', MENSAGENS.CATEGORIA_INVALIDA);
  }

  if (categoria.tipo !== TIPO_DA_NATUREZA[natureza]) {
    throw erroDeValidacao('categoriaId', MENSAGENS.CATEGORIA_DA_NATUREZA);
  }

  if (categoria.exigeDetalhe && !detalhe) {
    throw erroDeValidacao('categoriaDetalhe', MENSAGENS.DETALHE_OBRIGATORIO);
  }

  if (!categoria.exigeDetalhe && detalhe) {
    throw erroDeValidacao('categoriaDetalhe', MENSAGENS.DETALHE_SO_NO_OUTRO);
  }

  return detalhe ?? null;
}

/** @param {string} tenantId */
export function listarContas(tenantId) {
  return repositorio.listarContas(tenantId);
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
async function buscarConta(tenantId, id) {
  const [conta] = await repositorio.listarContas(tenantId, { id });

  if (!conta) {
    throw erroNaoEncontrado(MENSAGENS.CONTA_NAO_ENCONTRADA);
  }

  return conta;
}

/**
 * @param {string} tenantId
 * @param {{ nome: string, saldoInicialCentavos: number }} dados
 */
export async function criarConta(tenantId, dados) {
  const id = await repositorio.criarConta(tenantId, dados);

  if (!id) {
    throw erroDeConflito('nome', MENSAGENS.CONTA_REPETIDA);
  }

  return buscarConta(tenantId, id);
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome?: string, saldoInicialCentavos?: number, arquivada?: boolean }} dados
 */
export async function editarConta(tenantId, id, dados) {
  const resultado = await repositorio.editarConta(tenantId, id, dados);

  if (!resultado) {
    throw erroNaoEncontrado(MENSAGENS.CONTA_NAO_ENCONTRADA);
  }

  if (resultado === 'conflito') {
    throw erroDeConflito('nome', MENSAGENS.CONTA_REPETIDA);
  }

  return buscarConta(tenantId, id);
}

/**
 * As contas existem e não estão arquivadas (400 no campo, se não).
 *
 * @param {string} tenantId
 * @param {Record<string, string>} contasPorCampo ex.: `{ contaOrigemId: '...' }`
 */
export async function conferirContasAtivas(tenantId, contasPorCampo) {
  const ativas = new Set(
    (await repositorio.listarContas(tenantId, { incluirArquivadas: false })).map(
      (conta) => conta.id,
    ),
  );

  for (const [campo, id] of Object.entries(contasPorCampo)) {
    if (!ativas.has(id)) {
      throw erroDeValidacao(campo, MENSAGENS.CONTA_INVALIDA);
    }
  }
}
