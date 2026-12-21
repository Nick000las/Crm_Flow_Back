/**
 * @file Casos de uso dos lançamentos do financeiro (M7.1): criar (avulso, parcelado ou
 * recorrente), listar, detalhar, editar ("esta" ou "esta e as próximas"), excluir para a lixeira e
 * restaurar.
 */
import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';

import * as repositorio from '../adapters/lancamentos.repository.js';
import { listarBaixas } from '../adapters/movimentos.repository.js';
import { ESCOPOS, MENSAGENS, TIPOS_DE_SERIE } from '../constants.js';
import { conferirCategoria } from './cadastros.service.js';
import {
  dividirParcelas,
  ocorrenciasAGerar,
  primeiroVencimentoDaRecorrencia,
  situacaoDoLancamento,
  vencimentoDaOcorrencia,
} from './calculo.js';
import { descreverPessoas, hojeNoTenant, pessoaParaGravar } from './contexto.js';
import { baixaParaApi } from './movimentos.service.js';

/**
 * @typedef {import('./contexto.js').Contexto} Contexto
 * @typedef {import('../adapters/lancamentos.repository.js').LinhaDeLancamento} LinhaDeLancamento
 */

/**
 * @param {LinhaDeLancamento} linha
 * @param {string} hoje
 * @param {Map<string, { id: string, titulo: string }>} pessoas
 */
function formatar(linha, hoje, pessoas) {
  const { pessoaId, ...resto } = linha;

  delete resto.baixasAtivas;

  const pessoa = pessoaId ? pessoas.get(pessoaId) : null;

  return {
    ...resto,
    ...situacaoDoLancamento(linha, hoje),
    // Pessoa que o usuário não vê mais (anonimizada, na lixeira do CRM): só o id, sem dado.
    pessoa: pessoaId ? { id: pessoa?.id ?? pessoaId, titulo: pessoa?.titulo ?? null } : null,
  };
}

/**
 * @param {Contexto} ctx
 * @param {LinhaDeLancamento[]} linhas
 */
async function formatarVarios(ctx, linhas) {
  const [hoje, pessoas] = await Promise.all([
    hojeNoTenant(ctx.tenantId),
    descreverPessoas(
      ctx,
      linhas.map((linha) => linha.pessoaId),
    ),
  ]);

  return linhas.map((linha) => formatar(linha, hoje, pessoas));
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
async function buscarOuFalhar(tenantId, id) {
  const linha = await repositorio.buscarLancamento(tenantId, id);

  if (!linha) {
    throw erroNaoEncontrado(MENSAGENS.LANCAMENTO_NAO_ENCONTRADO);
  }

  return linha;
}

/**
 * As ocorrências a criar: uma (avulso); as parcelas, com a sobra na primeira; ou as 12 próximas
 * da recorrência (as anteriores a hoje, se o primeiro vencimento for passado, também).
 *
 * @param {{ valorCentavos: number, vencimento: string, repeticao?: any }} corpo
 * @param {string} hoje
 */
function planejarOcorrencias({ valorCentavos, vencimento, repeticao }, hoje) {
  if (!repeticao) {
    return { serie: null, ocorrencias: [{ ordem: null, vencimento, valorCentavos }] };
  }

  const serie = {
    tipo: repeticao.tipo,
    frequencia: repeticao.frequencia,
    ancora: vencimento,
    ancoraOrdem: 1,
    totalParcelas: repeticao.tipo === TIPOS_DE_SERIE.PARCELAMENTO ? repeticao.parcelas : null,
    termino: repeticao.termino ?? null,
  };

  if (repeticao.tipo === TIPOS_DE_SERIE.PARCELAMENTO) {
    const valores = dividirParcelas(valorCentavos, repeticao.parcelas);

    return {
      serie: { ...serie, valorCentavos: valores[valores.length - 1] },
      ocorrencias: valores.map((valor, indice) => ({
        ordem: indice + 1,
        vencimento: vencimentoDaOcorrencia(serie, indice + 1),
        valorCentavos: valor,
      })),
    };
  }

  return {
    serie: { ...serie, valorCentavos },
    ocorrencias: ocorrenciasAGerar(serie, { ultimaOrdem: 0, futuras: 0, hoje }).map((item) => ({
      ...item,
      valorCentavos,
    })),
  };
}

/**
 * @param {Contexto} ctx
 * @param {{
 *   natureza: string, descricao: string, valorCentavos: number, vencimento: string,
 *   categoriaId: string, categoriaDetalhe?: string | null, pessoaId?: string | null,
 *   contraparte?: string | null, observacao?: string | null, repeticao?: any,
 * }} corpo
 */
export async function criarLancamento(ctx, corpo) {
  const { tenantId } = ctx;
  const categoriaDetalhe = await conferirCategoria(
    tenantId,
    { categoriaId: corpo.categoriaId, detalhe: corpo.categoriaDetalhe },
    corpo.natureza,
  );
  const hoje = await hojeNoTenant(tenantId);

  if (corpo.repeticao?.tipo === TIPOS_DE_SERIE.RECORRENCIA) {
    exigirInicioRecente(corpo.vencimento, hoje);
  }

  const pessoaId = (await pessoaParaGravar(ctx, corpo.pessoaId)) ?? null;
  const { serie, ocorrencias } = planejarOcorrencias(corpo, hoje);

  const ids = await repositorio.criarLancamentos(tenantId, {
    natureza: corpo.natureza,
    criadoPor: ctx.userId,
    campos: {
      descricao: corpo.descricao,
      categoriaId: corpo.categoriaId,
      categoriaDetalhe,
      pessoaId,
      contraparte: corpo.contraparte ?? null,
      observacao: corpo.observacao ?? null,
    },
    serie,
    ocorrencias,
  });

  return formatarVarios(ctx, await repositorio.buscarLancamentos(tenantId, ids));
}

/**
 * @param {Contexto} ctx
 * @param {import('../adapters/lancamentos.repository.js').FiltroDeLancamentos} filtro
 */
export async function listarLancamentos(ctx, filtro) {
  const hoje = await hojeNoTenant(ctx.tenantId);
  const { itens, total } = await repositorio.listarLancamentos(ctx.tenantId, filtro, hoje);

  return {
    itens: await formatarVarios(ctx, itens),
    total,
    page: filtro.page,
    perPage: filtro.perPage,
  };
}

/**
 * O lançamento com as baixas (ativas e estornadas).
 *
 * @param {Contexto} ctx
 * @param {string} id
 */
export async function detalharLancamento(ctx, id) {
  const linha = await buscarOuFalhar(ctx.tenantId, id);
  const [[lancamento], baixas] = await Promise.all([
    formatarVarios(ctx, [linha]),
    listarBaixas(ctx.tenantId, { lancamentoId: id }),
  ]);

  return {
    ...lancamento,
    baixas: baixas.map(baixaParaApi),
  };
}

/**
 * A recorrência começa no máximo 1 mês antes de hoje (decisão do dono, 20/12): vale ao criar e ao
 * mover a âncora ("esta e as próximas"), que é o novo início das que faltam criar.
 *
 * @param {string} vencimento
 * @param {string} hoje
 */
function exigirInicioRecente(vencimento, hoje) {
  if (vencimento < primeiroVencimentoDaRecorrencia(hoje)) {
    throw erroDeValidacao('vencimento', MENSAGENS.RECORRENCIA_ANTIGA);
  }
}

/**
 * A categoria e o texto livre depois da edição. Sem mudar a categoria, o texto que vier troca o
 * gravado; trocar de categoria sem mandar o texto o apaga (a categoria nova confere se precisa).
 * Os dois `undefined`: a edição não mexe na categoria.
 *
 * @param {Contexto} ctx
 * @param {LinhaDeLancamento} linha
 * @param {{ categoriaId?: string, categoriaDetalhe?: string | null }} corpo
 */
async function categoriaDaEdicao(ctx, linha, { categoriaId, categoriaDetalhe }) {
  const mesma = categoriaId === undefined || categoriaId === linha.categoria.id;

  // A mesma categoria reenviada sem texto não muda nada: nem confere de novo uma categoria que
  // foi arquivada depois, nem leva a categoria (ou o texto) para as próximas que têm outra.
  if (mesma && categoriaDetalhe === undefined) {
    return { categoriaId: undefined, categoriaDetalhe: undefined };
  }

  const escolha = {
    categoriaId: categoriaId ?? linha.categoria.id,
    detalhe: categoriaDetalhe,
  };

  return {
    // Só o texto: a categoria de cada linha fica (o texto só vale nas "Outro", no repositório).
    categoriaId: mesma ? undefined : escolha.categoriaId,
    categoriaDetalhe: await conferirCategoria(ctx.tenantId, escolha, linha.natureza),
  };
}

/**
 * @param {LinhaDeLancamento} linha
 */
function exigirForaDaLixeira(linha) {
  if (linha.excluidoEm) {
    throw erroDeConflito('id', MENSAGENS.NA_LIXEIRA);
  }
}

/**
 * Edita a ocorrência, ou ela e as próximas da série (as que têm baixa ficam como estão). Com
 * baixa, só os dados descritivos mudam: valor e vencimento pedem o estorno antes (409). Mudar o
 * vencimento de "esta e as próximas" move a âncora da série: as seguintes andam junto.
 *
 * @param {Contexto} ctx
 * @param {string} id
 * @param {{
 *   escopo: string, descricao?: string, categoriaId?: string, categoriaDetalhe?: string | null,
 *   pessoaId?: string | null,
 *   contraparte?: string | null, observacao?: string | null, valorCentavos?: number,
 *   vencimento?: string,
 * }} corpo
 */
export async function editarLancamento(ctx, id, corpo) {
  const { tenantId } = ctx;
  const linha = await buscarOuFalhar(tenantId, id);

  exigirForaDaLixeira(linha);

  const { escopo, vencimento, ...resto } = corpo;
  const mudaValorOuVencimento = resto.valorCentavos !== undefined || vencimento !== undefined;

  if (mudaValorOuVencimento && linha.baixasAtivas > 0) {
    throw erroDeConflito('id', MENSAGENS.COM_BAIXA_SO_DESCRITIVO);
  }

  const emSerie = escopo === ESCOPOS.PROXIMAS && linha.serie;

  // Só quando a âncora muda de fato: reenviar o vencimento atual não é mover a série.
  if (
    emSerie &&
    linha.serie.tipo === TIPOS_DE_SERIE.RECORRENCIA &&
    vencimento !== undefined &&
    vencimento !== linha.vencimento
  ) {
    exigirInicioRecente(vencimento, await hojeNoTenant(tenantId));
  }

  const campos = {
    ...resto,
    ...(await categoriaDaEdicao(ctx, linha, resto)),
    pessoaId: await pessoaParaGravar(ctx, resto.pessoaId),
  };
  const ancora = {
    frequencia: linha.serie?.frequencia,
    ancora: vencimento,
    ancoraOrdem: linha.serie?.ordem ?? 1,
  };

  /**
   * A ocorrência pedida e, na série, as próximas sem baixa; mudar o vencimento recalcula cada
   * uma pela âncora nova.
   *
   * @param {{ id: string, ordem: number | null }[]} alvos
   */
  const planejar = (alvos) => ({
    ids: alvos.map((alvo) => alvo.id),
    vencimentos:
      vencimento === undefined
        ? undefined
        : new Map(
            alvos.map((alvo) => [
              alvo.id,
              emSerie ? vencimentoDaOcorrencia(ancora, /** @type {number} */ (alvo.ordem)) : vencimento,
            ]),
          ),
  });

  const atualizados = await repositorio.editarLancamentos(tenantId, {
    campos,
    soSemBaixa: mudaValorOuVencimento,
    ...(emSerie
      ? {
          serie: {
            id: linha.serie.id,
            aPartirDe: linha.serie.ordem,
            ancora:
              vencimento === undefined ? undefined : { dia: vencimento, ordem: linha.serie.ordem },
          },
          planejar: (ocorrencias) =>
            planejar(
              ocorrencias.filter(
                (ocorrencia) => ocorrencia.id === id || ocorrencia.baixasAtivas === 0,
              ),
            ),
        }
      : { alvos: planejar([{ id, ordem: linha.serie?.ordem ?? null }]) }),
  });

  // A ocorrência pedida ganhou baixa ou foi para a lixeira entre a leitura e a gravação.
  if (!atualizados.includes(id)) {
    const atual = await buscarOuFalhar(tenantId, id);

    exigirForaDaLixeira(atual);

    throw erroDeConflito('id', MENSAGENS.COM_BAIXA_SO_DESCRITIVO);
  }

  return { atualizados: atualizados.length, lancamento: await detalharLancamento(ctx, id) };
}

/**
 * Manda para a lixeira a ocorrência, ou ela e as próximas sem baixa. Na recorrência, "esta e as
 * próximas" encerra a série: o job não cria mais nenhuma.
 *
 * @param {Contexto} ctx
 * @param {string} id
 * @param {string} escopo
 */
export async function excluirLancamento(ctx, id, escopo) {
  const { tenantId } = ctx;
  const linha = await buscarOuFalhar(tenantId, id);

  exigirForaDaLixeira(linha);

  if (linha.baixasAtivas > 0) {
    throw erroDeConflito('id', MENSAGENS.COM_BAIXA_NAO_EXCLUI);
  }

  const emSerie = escopo === ESCOPOS.PROXIMAS && linha.serie;

  // Na série, as ocorrências com baixa ficam de fora (o repositório só exclui as sem baixa).
  const excluidos = await repositorio.excluirLancamentos(tenantId, {
    id,
    usuarioId: ctx.userId,
    serie: emSerie
      ? {
          id: linha.serie.id,
          aPartirDe: linha.serie.ordem,
          encerrar: linha.serie.tipo === TIPOS_DE_SERIE.RECORRENCIA,
        }
      : undefined,
  });

  if (excluidos === 0) {
    throw erroDeConflito('id', MENSAGENS.COM_BAIXA_NAO_EXCLUI);
  }

  return { excluidos };
}

/**
 * @param {Contexto} ctx
 * @param {string} id
 */
export async function restaurarLancamento(ctx, id) {
  if (!(await repositorio.restaurarLancamento(ctx.tenantId, id))) {
    throw erroNaoEncontrado(MENSAGENS.LANCAMENTO_NAO_ENCONTRADO);
  }

  return detalharLancamento(ctx, id);
}
