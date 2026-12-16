/**
 * @file Serviço da exportação das conversas de um titular (S2-G11, LGPD): pedido, geração e download.
 */
import { Buffer } from 'node:buffer';
import { setImmediate as agendarNaFila } from 'node:timers';

import { guardarArquivo, urlAssinada } from '#core/armazenamento/armazenamento.js';
import { ESTADOS_DO_ARQUIVO, TETO_POR_ARQUIVO_BYTES } from '#core/armazenamento/constants.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarPedido,
  buscarTitular,
  coletarDadosDoTitular,
  concluirPedido,
  criarPedidoSeAbrir,
  haAnonimizacaoPendente,
  listarPedidos,
  registrarAuditoria,
} from '../adapters/exportacao-do-titular.repository.js';
import {
  AUDITORIA_DA_EXPORTACAO,
  ERROS_DA_EXPORTACAO,
  ESTADOS_DA_EXPORTACAO,
  LIMITE_DE_EXPORTACAO,
  MIME_DA_EXPORTACAO,
  MODULO_DO_ARQUIVO,
  MS_POR_SEGUNDO,
  NOME_DO_ARQUIVO,
  RETENCAO_DO_ARQUIVO_DIAS,
  TTL_DA_URL_DE_DOWNLOAD_SEGUNDOS,
} from '../constants.js';
import { montarArquivoDoTitular } from './montagem.js';

/**
 * SERVICE: a exportação das conversas de um titular (S2-G11).
 *
 * - `solicitarExportacao`: confere o titular, recusa se há anonimização em andamento (o dado ainda
 *   não saiu do atendimento) e se ele já teve um pedido pendente ou pronto na última hora (falha de
 *   infraestrutura não conta) (trava por pessoa, no banco).
 *   Grava o pedido e a auditoria, e agenda a geração. Responde na hora, com `pendente`.
 * - `gerarExportacao`: monta o JSON (`montarArquivoDoTitular`), guarda no armazenamento privado
 *   (`#core/armazenamento`, retenção curta) e marca `pronta`. Qualquer falha vira `falhou` com um
 *   código estável, nunca a mensagem interna.
 * - `baixarExportacao`: só se `pronta`; devolve a URL assinada de vida curta e audita o download. A
 *   leitura do arquivo é conferida de novo no gancho `autorizarArquivo` (só quem pediu, DONO).
 *
 * Só ids, contagens e códigos vão para a auditoria e para os logs; nunca o conteúdo.
 *
 * @typedef {{ tenantId: string, usuarioId: string, papel: string }} Quem
 */

/**
 * Agenda a geração fora do pedido. Em teste, o chamador passa `agendar` para esperar o resultado.
 *
 * @param {() => Promise<unknown>} tarefa
 */
function agendarPadrao(tarefa) {
  agendarNaFila(() => {
    tarefa().catch(() => {
      console.error('[exportacao-do-titular] geração interrompida sem tratamento');
    });
  });
}

/**
 * @param {string} tenantId
 * @param {string} pessoaId
 */
async function titularOuNaoEncontrado(tenantId, pessoaId) {
  const titular = await buscarTitular(tenantId, pessoaId);

  if (!titular) {
    throw erroNaoEncontrado('Titular não encontrado.');
  }

  return titular;
}

/**
 * Pedido novo de exportação. Responde com o id e `pendente`; a geração roda depois.
 *
 * @param {Quem} quem
 * @param {string} pessoaId
 * @param {{ agendar?: (tarefa: () => Promise<unknown>) => void }} [opcoes]
 * @returns {Promise<{ id: string, status: string }>}
 */
export async function solicitarExportacao({ tenantId, usuarioId }, pessoaId, opcoes = {}) {
  const { agendar = agendarPadrao } = opcoes;

  await titularOuNaoEncontrado(tenantId, pessoaId);

  if (await haAnonimizacaoPendente(tenantId, pessoaId)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message:
        'Há uma anonimização deste titular em andamento. Tente de novo depois que ela terminar.',
    });
  }

  const criado = await criarPedidoSeAbrir(tenantId, {
    pessoaId,
    usuarioId,
    janelaSegundos: LIMITE_DE_EXPORTACAO.JANELA_SEGUNDOS,
  });

  if ('limitadoAte' in criado) {
    const segundos = Math.max(
      1,
      Math.ceil((criado.limitadoAte.getTime() - Date.now()) / MS_POR_SEGUNDO),
    );

    throw new AppError({
      statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
      code: ERROR_CODES.RATE_LIMITED,
      message: 'Já há uma exportação deste titular na última hora. Tente de novo mais tarde.',
      headers: { 'retry-after': String(segundos) },
      details: { tentarEm: criado.limitadoAte.toISOString() },
    });
  }

  agendar(() => gerarExportacao({ tenantId, pessoaId, pedidoId: criado.id }));

  return { id: criado.id, status: ESTADOS_DA_EXPORTACAO.PENDENTE };
}

/**
 * Monta e guarda o arquivo do pedido. Não lança: o resultado vai para o pedido.
 *
 * @param {{ tenantId: string, pessoaId: string, pedidoId: string }} pedido
 * @returns {Promise<{ status: string, erroCodigo: string | null }>}
 */
export async function gerarExportacao({ tenantId, pessoaId, pedidoId }) {
  try {
    const titular = await buscarTitular(tenantId, pessoaId);

    if (!titular) {
      return await encerrar(tenantId, pedidoId, ERROS_DA_EXPORTACAO.FALHA_INTERNA);
    }

    const dados = await coletarDadosDoTitular(tenantId, pessoaId);
    const { arquivo, contagens } = montarArquivoDoTitular({
      pessoa: titular,
      contatos: dados.contatos,
      conversas: dados.conversas,
      mensagens: dados.mensagens,
      geradoEm: new Date(),
    });
    const buffer = Buffer.from(JSON.stringify(arquivo), 'utf8');

    if (buffer.length > TETO_POR_ARQUIVO_BYTES) {
      return await encerrar(tenantId, pedidoId, ERROS_DA_EXPORTACAO.EXPORTACAO_GRANDE_DEMAIS);
    }

    const { arquivoId, estado } = await guardarArquivo({
      tenantId,
      modulo: MODULO_DO_ARQUIVO,
      mime: MIME_DA_EXPORTACAO,
      nome: NOME_DO_ARQUIVO,
      buffer,
      retencaoDias: RETENCAO_DO_ARQUIVO_DIAS,
      tiposSobPedido: [MIME_DA_EXPORTACAO],
    });

    if (estado !== ESTADOS_DO_ARQUIVO.DISPONIVEL) {
      return await encerrar(tenantId, pedidoId, ERROS_DA_EXPORTACAO.ARMAZENAMENTO_INDISPONIVEL);
    }

    await concluirPedido(tenantId, {
      id: pedidoId,
      status: ESTADOS_DA_EXPORTACAO.PRONTA,
      arquivoId,
      contagens,
    });

    return { status: ESTADOS_DA_EXPORTACAO.PRONTA, erroCodigo: null };
  } catch (erro) {
    console.error(`[exportacao-do-titular] pedido ${pedidoId} falhou (${erro?.name ?? 'Erro'})`);

    return encerrar(tenantId, pedidoId, ERROS_DA_EXPORTACAO.FALHA_INTERNA);
  }
}

/**
 * @param {string} tenantId
 * @param {string} pedidoId
 * @param {string} codigo
 */
async function encerrar(tenantId, pedidoId, codigo) {
  await concluirPedido(tenantId, {
    id: pedidoId,
    status: ESTADOS_DA_EXPORTACAO.FALHOU,
    erroCodigo: codigo,
  });

  return { status: ESTADOS_DA_EXPORTACAO.FALHOU, erroCodigo: codigo };
}

/**
 * @param {Record<string, unknown>} linha
 */
function paraResposta(linha) {
  return {
    id: linha.id,
    status: linha.status,
    erroCodigo: linha.erro_codigo ?? null,
    contagens: linha.contagens ?? null,
    criadaEm: linha.criada_em instanceof Date ? linha.criada_em.toISOString() : linha.criada_em,
    concluidaEm:
      linha.concluida_em instanceof Date
        ? linha.concluida_em.toISOString()
        : (linha.concluida_em ?? null),
  };
}

/**
 * Os últimos pedidos do titular.
 *
 * @param {Quem} quem
 * @param {string} pessoaId
 */
export async function listarExportacoes({ tenantId }, pessoaId) {
  await titularOuNaoEncontrado(tenantId, pessoaId);

  const linhas = await listarPedidos(tenantId, pessoaId);

  return linhas.map(paraResposta);
}

/**
 * Um pedido do titular (para acompanhar o preparo).
 *
 * @param {Quem} quem
 * @param {string} pessoaId
 * @param {string} pedidoId
 */
export async function consultarExportacao({ tenantId }, pessoaId, pedidoId) {
  await titularOuNaoEncontrado(tenantId, pessoaId);

  const linha = await buscarPedido(tenantId, pessoaId, pedidoId);

  if (!linha) {
    throw erroNaoEncontrado('Exportação não encontrada.');
  }

  return paraResposta(linha);
}

/**
 * URL assinada de download, só para pedido `pronta`. Audita quem baixou e quando.
 *
 * @param {Quem} quem
 * @param {string} pessoaId
 * @param {string} pedidoId
 * @returns {Promise<{ url: string, expiraEm: string }>}
 */
export async function baixarExportacao({ tenantId, usuarioId, papel }, pessoaId, pedidoId) {
  await titularOuNaoEncontrado(tenantId, pessoaId);

  const linha = await buscarPedido(tenantId, pessoaId, pedidoId);

  if (!linha) {
    throw erroNaoEncontrado('Exportação não encontrada.');
  }

  if (linha.status !== ESTADOS_DA_EXPORTACAO.PRONTA || !linha.arquivo_id) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: 'A exportação ainda não está pronta para download.',
    });
  }

  const link = await urlAssinada({
    tenantId,
    arquivoId: linha.arquivo_id,
    ator: { tenantId, usuarioId, papel, origem: 'usuario' },
    ttlSegundos: TTL_DA_URL_DE_DOWNLOAD_SEGUNDOS,
  });

  await registrarAuditoria(tenantId, {
    usuarioId,
    acao: AUDITORIA_DA_EXPORTACAO.ACAO_DOWNLOAD,
    pessoaId,
    detalhes: { exportacaoId: pedidoId },
  });

  return link;
}
