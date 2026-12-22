/**
 * @file Casos de uso da conciliação (M7.2): importar o extrato (OFX ou CSV), listar as linhas com
 * as sugestões de par, conciliar com um lançamento (cria a baixa) ou com uma baixa que já existe,
 * soltar, ignorar e reabrir. Quem decide é o usuário: nada é conciliado sozinho.
 */
import { createHash } from 'node:crypto';

import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';

import * as repositorio from '../adapters/extrato.repository.js';
import { buscarLancamento } from '../adapters/lancamentos.repository.js';
import { listarBaixas } from '../adapters/movimentos.repository.js';
import { LIMITES, MENSAGENS, MENSAGENS_DO_EXTRATO } from '../constants.js';
import { conferirContasAtivas } from './cadastros.service.js';
import { lerExtrato } from './extrato.leitor.js';
import { baixaParaApi, estornarBaixa, registrarBaixa } from './movimentos.service.js';

/** @typedef {import('./contexto.js').Contexto} Contexto */

const MOTIVO_DO_DESFAZER = 'Conciliação desfeita: a linha do extrato mudou durante o pedido';
const NATUREZA_DA_ENTRADA = 'receber';
const NATUREZA_DA_SAIDA = 'pagar';

/** @param {number} valorCentavos entrada (positivo) ↔ a receber; saída ↔ a pagar */
const naturezaDaLinha = (valorCentavos) =>
  valorCentavos > 0 ? NATUREZA_DA_ENTRADA : NATUREZA_DA_SAIDA;

/**
 * A chave da baixa criada pela conciliação: sai da linha e de quantas vezes ela já foi ligada, então
 * repetir o mesmo pedido devolve a mesma baixa, e refazer depois de um estorno cria outra.
 *
 * @param {string} linhaId
 * @param {number} tentativas
 */
function chaveDaConciliacao(linhaId, tentativas) {
  return createHash('sha256')
    .update(`${linhaId}:${tentativas}`)
    .digest('hex')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
}

/** @param {import('../adapters/extrato.repository.js').LinhaDoExtrato} linha */
function linhaParaApi(linha) {
  const saida = { ...linha };

  delete saida.tentativas;

  return saida;
}

/**
 * @param {string} tenantId
 * @param {string} linhaId
 */
async function lerLinha(tenantId, linhaId) {
  const linha = await repositorio.buscarLinha(tenantId, linhaId);

  if (!linha) {
    throw erroNaoEncontrado(MENSAGENS_DO_EXTRATO.LINHA_NAO_ENCONTRADA);
  }

  return linha;
}

/**
 * @param {string} tenantId
 * @param {string} linhaId
 */
async function lerLinhaPendente(tenantId, linhaId) {
  const linha = await lerLinha(tenantId, linhaId);

  if (linha.situacao === 'conciliada') {
    throw erroDeConflito('id', MENSAGENS_DO_EXTRATO.LINHA_CONCILIADA);
  }

  if (linha.situacao === 'ignorada') {
    throw erroDeConflito('id', MENSAGENS_DO_EXTRATO.LINHA_IGNORADA);
  }

  return linha;
}

/**
 * Importa o extrato numa conta ativa. A linha que já foi importada (mesma chave na conta) é pulada,
 * então reenviar o arquivo, ou um período que se sobrepõe, só traz o que é novo.
 *
 * @param {Contexto} ctx
 * @param {string} contaId
 * @param {{ buffer: Uint8Array, nome?: string }} arquivo
 */
export async function importarExtrato(ctx, contaId, arquivo) {
  const { tenantId } = ctx;

  await conferirContasAtivas(tenantId, { contaId });

  const { formato, linhas, descartadas } = lerExtrato(arquivo.buffer);
  const importadas =
    linhas.length === 0
      ? 0
      : await repositorio.importarLinhas(tenantId, {
          contaId,
          arquivoNome: arquivo.nome?.slice(0, LIMITES.NOME_DO_ARQUIVO),
          criadoPor: ctx.userId,
          linhas,
        });

  return { formato, importadas, jaImportadas: linhas.length - importadas, descartadas };
}

/**
 * As linhas da situação pedida (pendentes por padrão), com as sugestões de par nas pendentes e a
 * contagem de cada situação.
 *
 * @param {Contexto} ctx
 * @param {{ contaId?: string, situacao: string, page: number, perPage: number }} filtro
 */
export async function listarLinhas(ctx, filtro) {
  const { itens, total, resumo } = await repositorio.listarLinhas(ctx.tenantId, filtro);
  const pendentes = itens.filter((linha) => linha.situacao === 'pendente').map((linha) => linha.id);
  const sugestoes =
    pendentes.length > 0 ? await repositorio.sugerirPares(ctx.tenantId, pendentes) : new Map();

  return {
    itens: itens.map((linha) => ({
      ...linhaParaApi(linha),
      ...(sugestoes.has(linha.id) ? { sugestoes: sugestoes.get(linha.id) } : {}),
    })),
    total,
    page: filtro.page,
    perPage: filtro.perPage,
    resumo,
  };
}

/**
 * @param {Contexto} ctx
 * @param {import('../adapters/extrato.repository.js').LinhaDoExtrato} linha
 * @param {string} baixaId
 * @param {{ comissoes?: object[], semRegra?: object[] }} [gerado] o que a baixa nova gerou (M7.4)
 */
async function resultadoDaConciliacao(ctx, linha, baixaId, { comissoes, semRegra } = {}) {
  const [baixa] = await listarBaixas(ctx.tenantId, { id: baixaId });

  return {
    linha: linhaParaApi(await lerLinha(ctx.tenantId, linha.id)),
    baixa: { ...baixaParaApi(baixa), ...(comissoes && { comissoes, semRegra }) },
  };
}

/**
 * Cria a baixa do lançamento com o valor, a data e a conta da linha, e liga as duas. Se a linha
 * mudou no meio do pedido, a baixa que este pedido criou é estornada.
 *
 * @param {Contexto} ctx
 * @param {import('../adapters/extrato.repository.js').LinhaDoExtrato} linha
 * @param {{ lancamentoId: string, forma: string }} corpo
 */
async function conciliarComLancamento(ctx, linha, corpo) {
  const lancamento = await buscarLancamento(ctx.tenantId, corpo.lancamentoId);

  if (!lancamento) {
    throw erroNaoEncontrado(MENSAGENS.LANCAMENTO_NAO_ENCONTRADO);
  }

  if (lancamento.natureza !== naturezaDaLinha(linha.valorCentavos)) {
    throw erroDeValidacao('lancamentoId', MENSAGENS_DO_EXTRATO.NATUREZA_DA_LINHA);
  }

  const { baixa, criada } = await registrarBaixa(ctx, corpo.lancamentoId, {
    chave: chaveDaConciliacao(linha.id, linha.tentativas),
    contaId: linha.contaId,
    forma: corpo.forma,
    valorCentavos: Math.abs(linha.valorCentavos),
    jurosCentavos: 0,
    descontoCentavos: 0,
    data: linha.data,
  });
  const ligacao = await repositorio.ligarBaixa(ctx.tenantId, {
    linhaId: linha.id,
    baixaId: baixa.id,
    tentativas: linha.tentativas,
  });

  if (ligacao !== 'ligada') {
    // Outro pedido igual ligou esta mesma baixa primeiro: o resultado é o mesmo.
    const atual = await lerLinha(ctx.tenantId, linha.id);

    if (atual.baixaId !== baixa.id) {
      if (criada) {
        // Falhar ao desfazer não pode esconder o 409 de quem pediu.
        await estornarBaixa(ctx, baixa.id, MOTIVO_DO_DESFAZER).catch((erro) =>
          console.error(`[financeiro] baixa ${baixa.id} da conciliação não foi estornada: ${erro?.message}`),
        );
      }

      throw erroDeConflito('id', MENSAGENS_DO_EXTRATO.LINHA_MUDOU);
    }
  }

  return resultadoDaConciliacao(ctx, linha, baixa.id, baixa);
}

/**
 * Liga a linha a uma baixa que já existe (o usuário já tinha dado baixa à mão): da mesma conta, de
 * valor igual ao da linha, no sentido certo, não estornada e sem outra linha.
 *
 * @param {Contexto} ctx
 * @param {import('../adapters/extrato.repository.js').LinhaDoExtrato} linha
 * @param {{ baixaId: string }} corpo
 */
async function conciliarComBaixa(ctx, linha, corpo) {
  const baixa = await repositorio.buscarBaixaParaConciliar(ctx.tenantId, corpo.baixaId);

  if (!baixa) {
    throw erroNaoEncontrado(MENSAGENS.BAIXA_NAO_ENCONTRADA);
  }

  if (baixa.estornada) {
    throw erroDeValidacao('baixaId', MENSAGENS_DO_EXTRATO.BAIXA_ESTORNADA);
  }

  if (baixa.contaId !== linha.contaId) {
    throw erroDeValidacao('baixaId', MENSAGENS_DO_EXTRATO.CONTA_DA_BAIXA);
  }

  if (baixa.valorCentavos !== Math.abs(linha.valorCentavos)) {
    throw erroDeValidacao('baixaId', MENSAGENS_DO_EXTRATO.VALOR_DA_BAIXA);
  }

  if (baixa.natureza !== naturezaDaLinha(linha.valorCentavos)) {
    throw erroDeValidacao('baixaId', MENSAGENS_DO_EXTRATO.NATUREZA_DA_LINHA);
  }

  const ligacao = await repositorio.ligarBaixa(ctx.tenantId, {
    linhaId: linha.id,
    baixaId: corpo.baixaId,
    tentativas: linha.tentativas,
  });

  if (ligacao === 'baixa_em_uso') {
    throw erroDeConflito('baixaId', MENSAGENS_DO_EXTRATO.BAIXA_JA_CONCILIADA);
  }

  if (ligacao === 'mudou') {
    throw erroDeConflito('id', MENSAGENS_DO_EXTRATO.LINHA_MUDOU);
  }

  return resultadoDaConciliacao(ctx, linha, corpo.baixaId);
}

/**
 * Concilia uma linha pendente com um lançamento (`lancamentoId` e `forma`: cria a baixa) ou com
 * uma baixa existente (`baixaId`).
 *
 * @param {Contexto} ctx
 * @param {string} linhaId
 * @param {{ lancamentoId?: string, baixaId?: string, forma?: string }} corpo
 */
export async function conciliar(ctx, linhaId, corpo) {
  const linha = await lerLinhaPendente(ctx.tenantId, linhaId);

  return corpo.baixaId
    ? conciliarComBaixa(ctx, linha, { baixaId: corpo.baixaId })
    : conciliarComLancamento(ctx, linha, {
        lancamentoId: /** @type {string} */ (corpo.lancamentoId),
        forma: /** @type {string} */ (corpo.forma),
      });
}

/**
 * Desfaz a ligação: a linha volta às pendentes e a baixa continua (para desfazê-la, estorne).
 *
 * @param {Contexto} ctx
 * @param {string} linhaId
 */
export async function desconciliar(ctx, linhaId) {
  const linha = await lerLinha(ctx.tenantId, linhaId);

  if (linha.situacao !== 'conciliada' || !linha.baixaId) {
    throw erroDeConflito('id', MENSAGENS_DO_EXTRATO.LINHA_NAO_CONCILIADA);
  }

  if (!(await repositorio.soltarLinha(ctx.tenantId, linha.id, linha.baixaId))) {
    throw erroDeConflito('id', MENSAGENS_DO_EXTRATO.LINHA_MUDOU);
  }

  return { linha: linhaParaApi(await lerLinha(ctx.tenantId, linha.id)) };
}

/**
 * Ignora uma linha pendente (tarifa já lançada de outro jeito, movimento que não é do negócio) ou
 * reabre uma ignorada.
 *
 * @param {Contexto} ctx
 * @param {string} linhaId
 * @param {boolean} ignorar
 */
export async function mudarIgnorada(ctx, linhaId, ignorar) {
  const linha = await lerLinha(ctx.tenantId, linhaId);
  const mudou = await repositorio.mudarIgnorada(ctx.tenantId, linha.id, {
    ignorar,
    usuarioId: ctx.userId,
  });

  if (!mudou) {
    throw erroDeConflito(
      'id',
      ignorar ? MENSAGENS_DO_EXTRATO.LINHA_NAO_PENDENTE : MENSAGENS_DO_EXTRATO.LINHA_NAO_IGNORADA,
    );
  }

  return { linha: linhaParaApi(await lerLinha(ctx.tenantId, linha.id)) };
}
