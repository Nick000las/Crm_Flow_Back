/**
 * @file Casos de uso da comissão (M7.4): os cadastros (profissionais, especialidades, convênios),
 * a comissão marcada na conta a receber, o que a baixa gera e as pendências do estorno.
 */
import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { regrasAtivasDoTipo } from '#core/regras/regras.service.js';

import * as repositorio from '../adapters/comissao.repository.js';
import {
  COMISSAO,
  MENSAGENS_DA_COMISSAO as MENSAGENS,
  NATUREZAS,
  TIPOS_DE_CLASSIFICACAO,
} from '../constants.js';
import { comissaoDaBaixa, escolherRegra, vencimentoDaComissao } from './comissao.calculo.js';

/**
 * @typedef {import('./contexto.js').Contexto} Contexto
 * @typedef {{ profissionais: { id: string, parte: number }[], custoCentavos: number,
 *   convenioId: string | null }} ComissaoDaConta
 */

export const { listarClassificacoes, listarProfissionais } = repositorio;

/** @param {string} tenantId @param {{ tipo: string, nome: string }} dados */
export async function criarClassificacao(tenantId, dados) {
  const criada = await repositorio.criarClassificacao(tenantId, dados);

  if (!criada) {
    throw erroDeConflito('nome', MENSAGENS.CLASSIFICACAO_REPETIDA);
  }

  return criada;
}

/** @param {string} tenantId @param {string} id @param {{ nome?: string, arquivada?: boolean }} dados */
export async function editarClassificacao(tenantId, id, dados) {
  const resultado = await repositorio.editarClassificacao(tenantId, id, dados);

  if (!resultado) {
    throw erroNaoEncontrado(MENSAGENS.CLASSIFICACAO_NAO_ENCONTRADA);
  }

  if (resultado.conflito) {
    throw erroDeConflito('nome', MENSAGENS.CLASSIFICACAO_REPETIDA);
  }

  return resultado.classificacao;
}

/**
 * @param {string} tenantId
 * @param {{ usuarioId?: string | null, especialidadeId?: string | null }} dados
 */
async function conferirVinculos(tenantId, { usuarioId, especialidadeId }) {
  if (usuarioId && !(await repositorio.existeUsuario(tenantId, usuarioId))) {
    throw erroDeValidacao('usuarioId', MENSAGENS.USUARIO_INVALIDO);
  }

  if (especialidadeId) {
    const especialidades = await repositorio.listarClassificacoes(tenantId, {
      tipo: TIPOS_DE_CLASSIFICACAO.ESPECIALIDADE,
    });

    if (!especialidades.some(({ id }) => id === especialidadeId)) {
      throw erroDeValidacao('especialidadeId', MENSAGENS.ESPECIALIDADE_INVALIDA);
    }
  }
}

/** @param {string} tenantId @param {string} id */
async function buscarProfissional(tenantId, id) {
  const [profissional] = await repositorio.listarProfissionais(tenantId, {
    id,
    incluirArquivados: true,
  });

  return profissional;
}

/**
 * @param {string} tenantId
 * @param {{ nome: string, usuarioId?: string | null, especialidadeId?: string | null }} dados
 */
export async function criarProfissional(tenantId, dados) {
  await conferirVinculos(tenantId, dados);

  const id = await repositorio.criarProfissional(tenantId, dados);

  if (!id) {
    throw erroDeConflito('nome', MENSAGENS.PROFISSIONAL_REPETIDO);
  }

  return buscarProfissional(tenantId, id);
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome?: string, usuarioId?: string | null, especialidadeId?: string | null,
 *   arquivado?: boolean }} dados
 */
export async function editarProfissional(tenantId, id, dados) {
  await conferirVinculos(tenantId, dados);

  const resultado = await repositorio.editarProfissional(tenantId, id, dados);

  if (!resultado) {
    throw erroNaoEncontrado(MENSAGENS.PROFISSIONAL_NAO_ENCONTRADO);
  }

  if (resultado.conflito) {
    throw erroDeConflito('nome', MENSAGENS.PROFISSIONAL_REPETIDO);
  }

  return buscarProfissional(tenantId, id);
}

/**
 * A comissão marcada na conta pode ser gravada: só em conta a receber, com pessoas e convênio
 * ativos (os que a conta já tinha podem ter sido arquivados depois). `undefined` não mexe; `null`
 * tira.
 *
 * @param {string} tenantId
 * @param {ComissaoDaConta | null | undefined} comissao
 * @param {string} natureza
 * @param {{ profissionais: { id: string }[], convenio: { id: string } | null } | null} [atual]
 */
export async function conferirComissao(tenantId, comissao, natureza, atual) {
  if (!comissao) {
    return comissao;
  }

  if (natureza !== NATUREZAS.RECEBER) {
    throw erroDeValidacao('comissao', MENSAGENS.SO_A_RECEBER);
  }

  const { profissionais, convenioId } = comissao;
  const [pessoas, convenios] = await Promise.all([
    repositorio.buscarNomesAtivos(tenantId, { profissionais: profissionais.map(({ id }) => id) }),
    repositorio.buscarNomesAtivos(tenantId, { convenios: convenioId ? [convenioId] : [] }),
  ]);
  const jaMarcados = new Set(atual?.profissionais.map(({ id }) => id));

  if (profissionais.some(({ id }) => !pessoas.has(id) && !jaMarcados.has(id))) {
    throw erroDeValidacao('comissao.profissionais', MENSAGENS.PROFISSIONAL_INVALIDO);
  }

  if (convenioId && !convenios.has(convenioId) && atual?.convenio?.id !== convenioId) {
    throw erroDeValidacao('comissao.convenioId', MENSAGENS.CONVENIO_INVALIDO);
  }

  return comissao;
}

/**
 * O que a baixa nova gera, na mesma transação dela: uma conta a pagar por pessoa marcada, pela
 * regra ativa de agora. Valor zero não gera conta; negativo (o desconto que quitou derrubou a
 * base) vira pendência do que já foi gerado a mais. Devolve quem ficou sem regra, para a tela
 * avisar.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {import('../adapters/movimentos.repository.js').LinhaDeBaixa} baixa
 * @returns {Promise<{ id: string, nome: string }[]>}
 */
export async function gerarComissoes(tx, tenantId, baixa) {
  const origem = await repositorio.contaDaComissao(tx, tenantId, baixa);

  if (!origem) {
    return [];
  }

  const { conta, anteriores, categoriaId, convenioId } = origem;
  const regras = await regrasAtivasDoTipo(tenantId, COMISSAO.TIPO_DE_REGRA, tx);
  const nova = {
    forma: baixa.forma,
    valorCentavos: baixa.valorCentavos,
    descontoCentavos: baixa.descontoCentavos,
  };
  const semRegra = [];

  for (const { id, nome, especialidadeId, parte } of origem.profissionais) {
    const regra = escolherRegra(regras, {
      profissionalId: id,
      especialidadeId,
      convenioId,
      categoriaId,
    });

    if (!regra) {
      semRegra.push({ id, nome });
      continue;
    }

    const valorCentavos = comissaoDaBaixa({ regra: regra.dados, conta, parte, anteriores, nova });

    const comissao = {
      baixaId: baixa.id,
      profissional: { id, nome },
      regraVersaoId: regra.versaoId,
      calculo: { conta, parte, anteriores, nova },
    };

    if (valorCentavos > 0) {
      await repositorio.inserirComissao(tx, tenantId, {
        ...comissao,
        valorCentavos,
        vencimento: vencimentoDaComissao(regra.dados.vencimento, baixa.data),
        descricao: origem.descricao,
        criadoPor: baixa.criadoPor,
      });
    }

    const excedente = await excedenteDe(tx, tenantId, valorCentavos, {
      lancamentoId: baixa.lancamentoId,
      profissionalId: id,
      baixaId: baixa.id,
    });

    if (excedente > 0) {
      await repositorio.inserirExcedente(tx, tenantId, { ...comissao, valorCentavos: excedente });
    }
  }

  return semRegra;
}

/**
 * Quanto a baixa deixou de excedente: o que a comissão caiu, até o que a pessoa ainda tem gerado
 * nesta conta (sem regra na época, por exemplo, não há o que devolver).
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {number} valorCentavos o que a baixa gera (`comissaoDaBaixa`)
 * @param {{ lancamentoId: string, profissionalId: string, baixaId: string }} de
 */
async function excedenteDe(tx, tenantId, valorCentavos, de) {
  return valorCentavos < 0
    ? Math.min(-valorCentavos, await repositorio.comissaoGerada(tx, tenantId, de))
    : 0;
}

/**
 * Depois do estorno, na mesma transação: acerta as comissões da baixa estornada e refaz os
 * excedentes pendentes da conta com as baixas que sobraram (zero cancela).
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ baixaId: string, lancamentoId: string }} estorno
 */
export async function acertarComissoes(tx, tenantId, estorno) {
  await repositorio.acertarComissoes(tx, tenantId, estorno);

  const { lancamentoId } = estorno;

  for (const pendente of await repositorio.excedentesPendentes(tx, tenantId, lancamentoId)) {
    const { id, baixaId, profissionalId, estornada, regra, calculo } = pendente;
    let excedente = 0;

    if (!estornada) {
      const { anteriores } = await repositorio.contaDaComissao(tx, tenantId, {
        lancamentoId,
        id: baixaId,
      });

      excedente = await excedenteDe(
        tx,
        tenantId,
        comissaoDaBaixa({ ...calculo, regra, anteriores }),
        {
          lancamentoId,
          profissionalId,
          baixaId,
        },
      );
    }

    await repositorio.ajustarExcedente(tx, tenantId, id, excedente);
  }
}

/** @param {string} tenantId @param {{ id?: string, baixaId?: string, origemId?: string }} de */
export async function comissoesDe(tenantId, de) {
  return (await repositorio.listarComissoes(tenantId, de)).itens;
}

/**
 * @param {string} tenantId
 * @param {{ profissionalId?: string, estado?: string, page: number, perPage: number }} filtro
 */
export async function listarComissoes(tenantId, filtro) {
  const { itens, total } = await repositorio.listarComissoes(tenantId, filtro);

  return { itens, total, page: filtro.page, perPage: filtro.perPage };
}

/**
 * O DONO já acertou por fora a pendência: a comissão paga cuja origem foi estornada, ou o
 * excedente. A conta a pagar não muda.
 *
 * @param {Contexto} ctx
 * @param {string} id
 * @param {{ observacao?: string | null }} corpo
 */
export async function resolverComissao(ctx, id, { observacao }) {
  const resolvida = await repositorio.resolverComissao(ctx.tenantId, id, {
    usuarioId: ctx.userId,
    observacao: observacao ?? null,
  });
  const [comissao] = await comissoesDe(ctx.tenantId, { id });

  if (!comissao) {
    throw erroNaoEncontrado(MENSAGENS.COMISSAO_NAO_ENCONTRADA);
  }

  if (!resolvida) {
    throw erroDeConflito('id', MENSAGENS.NAO_PENDENTE);
  }

  return comissao;
}
