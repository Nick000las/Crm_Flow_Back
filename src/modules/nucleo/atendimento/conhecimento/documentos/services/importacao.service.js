/**
 * @file SERVICE: importação de página por URL para a base de conhecimento (S2-C02, BC-02).
 * Busca a página (buscador injetável, com as proteções contra SSRF), extrai o texto principal,
 * guarda como um TXT no C5 e entrega ao mesmo pipeline de trechos e embeddings do C01. A
 * reimportação (mesma URL) troca o conteúdo do MESMO documento, sem duplicar.
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import { excluirArquivo, guardarArquivo } from '#core/armazenamento/armazenamento.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { uuidSchema } from '#shared/validators/index.js';

import {
  buscarDocumento,
  buscarIdPorHash,
  contarDocumentos,
} from '../adapters/documentos.repository.js';
import {
  buscarDocumentoPorUrl,
  concluirImportacao,
  contarPaginasImportadas,
  inserirDocumentoDeUrl,
  marcarComoReimportado,
  reservarImportacao,
  substituirConteudoDaPagina,
} from '../adapters/importacoes.repository.js';
import { LIMITES_DOS_DOCUMENTOS, MIMES_SOB_PEDIDO, TIPOS_DE_DOCUMENTO } from '../constants.js';
import { sanearNome } from '../deteccao.js';
import { criarBuscadorDePaginas } from '../importacao-url/buscador.js';
import {
  LIMITES_DA_IMPORTACAO,
  MENSAGENS_DA_IMPORTACAO,
  MOTIVOS_DA_IMPORTACAO,
  MOTIVOS_DE_RECUSA,
  ORIGENS_DO_DOCUMENTO,
  RESULTADOS_DA_IMPORTACAO,
} from '../importacao-url/constants.js';
import { ErroDeImportacao } from '../importacao-url/erro.js';
import { extrairDaPagina } from '../importacao-url/extracao-html.js';
import { validarUrl } from '../importacao-url/url.js';
import { documentoParaApi, enfileirarOuMarcar } from './documentos.service.js';

/**
 * Regras:
 *
 * - A URL passa por `validarUrl` antes de qualquer coisa; o buscador revalida cada passo.
 * - A chave da reimportação é a URL pedida, normalizada, sem fragmento (uma por tenant).
 * - Limites por tenant (recusa antes da rede): 50 páginas, 100 documentos no total (a mesma
 *   base do C01), 10 importações por hora e uma por vez (`reservarImportacao`, com trava).
 * - Toda tentativa que passou da checagem estática fica em `importacoes_url_conhecimento`
 *   (quem, qual URL, resultado e motivo): é a auditoria e o contador.
 * - O texto da página é DADO: segue como qualquer documento (nunca instrução).
 * - Conteúdo idêntico ao de outro documento: 409. Reimportar com conteúdo igual: só atualiza a
 *   data (sem custo de embeddings).
 *
 * @typedef {import('../importacao-url/buscador.js').BuscarPagina} BuscarPagina
 * @typedef {{ buscarPagina?: BuscarPagina }} DependenciasDaImportacao
 */

/** @type {BuscarPagina | null} */
let buscadorPadrao = null;

/** O buscador real (criado sob demanda). */
function buscadorDeRede() {
  buscadorPadrao ??= criarBuscadorDePaginas();

  return buscadorPadrao;
}

const STATUS_DO_MOTIVO = new Map([
  [MOTIVOS_DA_IMPORTACAO.LIMITE_POR_HORA, HTTP_STATUS.TOO_MANY_REQUESTS],
  [MOTIVOS_DA_IMPORTACAO.LIMITE_DE_PAGINAS, HTTP_STATUS.CONFLICT],
  [MOTIVOS_DA_IMPORTACAO.LIMITE_DE_DOCUMENTOS, HTTP_STATUS.CONFLICT],
  [MOTIVOS_DA_IMPORTACAO.IMPORTACAO_EM_ANDAMENTO, HTTP_STATUS.CONFLICT],
  [MOTIVOS_DA_IMPORTACAO.CONTEUDO_DUPLICADO, HTTP_STATUS.CONFLICT],
  [MOTIVOS_DA_IMPORTACAO.ARMAZENAMENTO_INDISPONIVEL, HTTP_STATUS.SERVICE_UNAVAILABLE],
]);

const CODIGO_DO_STATUS = new Map([
  [HTTP_STATUS.TOO_MANY_REQUESTS, ERROR_CODES.RATE_LIMITED],
  [HTTP_STATUS.CONFLICT, ERROR_CODES.RESOURCE_CONFLICT],
  [HTTP_STATUS.SERVICE_UNAVAILABLE, ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE],
]);

/**
 * @param {ErroDeImportacao} erro
 * @param {Record<string, unknown>} [detalhes]
 */
export function erroPublicoDaImportacao(erro, detalhes = {}) {
  const status = STATUS_DO_MOTIVO.get(erro.motivo) ?? HTTP_STATUS.BAD_REQUEST;

  return new AppError({
    statusCode: status,
    code: CODIGO_DO_STATUS.get(status) ?? ERROR_CODES.VALIDATION_ERROR,
    message: erro.message,
    fields: { url: [erro.message] },
    details: { motivo: erro.motivo, ...detalhes },
  });
}

/** @param {string} motivo @param {Record<string, unknown>} [detalhes] */
const recusar = (motivo, detalhes) =>
  erroPublicoDaImportacao(new ErroDeImportacao(motivo), detalhes);

/** Nome do arquivo guardado no C5. @param {string} titulo */
const nomeDoOriginal = (titulo) => sanearNome(titulo, 'txt');

/**
 * Guarda o texto no C5. Falha do armazenamento: não deixa original e vira 503.
 *
 * @param {string} tenantId
 * @param {string} nome
 * @param {Buffer} buffer
 */
async function guardarTexto(tenantId, nome, buffer) {
  const { arquivoId, estado } = await guardarArquivo({
    tenantId,
    modulo: MODULO_ATENDIMENTO,
    mime: TIPOS_DE_DOCUMENTO.txt.mime,
    nome: nomeDoOriginal(nome),
    buffer,
    tiposSobPedido: MIMES_SOB_PEDIDO,
  });

  if (estado !== 'disponivel') {
    await excluirArquivo({ tenantId, arquivoId });

    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.ARMAZENAMENTO_INDISPONIVEL);
  }

  return arquivoId;
}

/**
 * Antes da rede: limites que dependem só do banco (não gastam a cota da hora).
 *
 * @param {string} tenantId
 * @param {import('../adapters/importacoes.repository.js').DocumentoDaUrl | null} existente
 */
async function conferirLimitesDaBase(tenantId, existente) {
  if (existente) {
    return;
  }

  if ((await contarPaginasImportadas(tenantId)) >= LIMITES_DA_IMPORTACAO.PAGINAS_POR_TENANT) {
    throw recusar(MOTIVOS_DA_IMPORTACAO.LIMITE_DE_PAGINAS, {
      limite: LIMITES_DA_IMPORTACAO.PAGINAS_POR_TENANT,
    });
  }

  if ((await contarDocumentos(tenantId)) >= LIMITES_DOS_DOCUMENTOS.DOCUMENTOS_POR_TENANT) {
    throw recusar(MOTIVOS_DA_IMPORTACAO.LIMITE_DE_DOCUMENTOS, {
      limite: LIMITES_DOS_DOCUMENTOS.DOCUMENTOS_POR_TENANT,
    });
  }
}

/**
 * Depois da busca: grava (novo ou troca) e enfileira.
 *
 * @param {{ tenantId: string, usuarioId: string | null, url: string,
 *   existente: import('../adapters/importacoes.repository.js').DocumentoDaUrl | null,
 *   pagina: { titulo: string, canonica: string | null, texto: string } }} dados
 */
async function gravar({ tenantId, usuarioId, url, existente, pagina }) {
  const buffer = Buffer.from(`${pagina.titulo}\n\n${pagina.texto}`, 'utf8');
  const hash = createHash('sha256').update(buffer).digest('hex');
  const nome = pagina.titulo;

  if (existente?.hash === hash && existente.estado === 'pronto') {
    const documento = await marcarComoReimportado(tenantId, existente.id, pagina.canonica);

    if (!documento) {
      throw erroNaoEncontrado(MENSAGENS_DA_IMPORTACAO.NAO_ENCONTRADO);
    }

    return { documento, criado: false, mudou: false };
  }

  const igual = await buscarIdPorHash(tenantId, hash);

  if (igual && igual !== existente?.id) {
    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.CONTEUDO_DUPLICADO);
  }

  const arquivoId = await guardarTexto(tenantId, nome, buffer);

  if (existente) {
    const troca = await substituirConteudoDaPagina(tenantId, existente.id, {
      nome,
      tamanhoBytes: buffer.length,
      hash,
      arquivoId,
      urlCanonica: pagina.canonica,
    });

    if (!troca) {
      await excluirArquivo({ tenantId, arquivoId });

      throw erroNaoEncontrado(MENSAGENS_DA_IMPORTACAO.NAO_ENCONTRADO);
    }

    if (troca.arquivoAntigo) {
      await excluirArquivo({ tenantId, arquivoId: troca.arquivoAntigo });
    }

    return {
      documento: await enfileirarOuMarcar(tenantId, troca.documento),
      criado: false,
      mudou: true,
    };
  }

  const novo = await inserirDocumentoDeUrl(tenantId, {
    nome,
    tamanhoBytes: buffer.length,
    hash,
    arquivoId,
    url,
    urlCanonica: pagina.canonica,
    enviadoPor: usuarioId,
  });

  if (!novo) {
    // Outro envio do mesmo conteúdo ou da mesma URL ganhou a corrida: não deixa original órfão.
    await excluirArquivo({ tenantId, arquivoId });

    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.CONTEUDO_DUPLICADO);
  }

  return { documento: await enfileirarOuMarcar(tenantId, novo), criado: true, mudou: true };
}

/**
 * Importa (ou reimporta, se a URL já tem documento) uma página pública.
 *
 * @param {{ tenantId: string, usuarioId: string | null, url: unknown }} pedido
 * @param {DependenciasDaImportacao} [dependencias]  `buscarPagina` falso nos testes
 */
export async function importarPagina(
  { tenantId, usuarioId, url: entrada },
  { buscarPagina = buscadorDeRede() } = {},
) {
  let url;

  try {
    url = validarUrl(entrada).href;
  } catch (erro) {
    if (erro instanceof ErroDeImportacao) {
      throw erroPublicoDaImportacao(erro);
    }

    throw erro;
  }

  const existente = await buscarDocumentoPorUrl(tenantId, url);

  await conferirLimitesDaBase(tenantId, existente);

  const reserva = await reservarImportacao(tenantId, { usuarioId, url });

  if ('recusa' in reserva) {
    throw recusar(
      reserva.recusa === 'em_andamento'
        ? MOTIVOS_DA_IMPORTACAO.IMPORTACAO_EM_ANDAMENTO
        : MOTIVOS_DA_IMPORTACAO.LIMITE_POR_HORA,
      reserva.recusa === 'limite_por_hora'
        ? { limite: LIMITES_DA_IMPORTACAO.IMPORTACOES_POR_HORA }
        : {},
    );
  }

  const { importacaoId } = reserva;

  try {
    const bruta = await buscarPagina(url);
    const pagina = extrairDaPagina(bruta);
    const { documento, criado, mudou } = await gravar({
      tenantId,
      usuarioId,
      url,
      existente,
      pagina,
    });

    await concluirImportacao(tenantId, importacaoId, {
      resultado: RESULTADOS_DA_IMPORTACAO.OK,
      documentoId: documento.id,
    });

    return { documento: documentoParaApi(documento), criado, mudou, truncado: pagina.truncado };
  } catch (erro) {
    const conhecido = erro instanceof ErroDeImportacao;
    const motivo = conhecido ? erro.motivo : MOTIVOS_DA_IMPORTACAO.FALHA_INTERNA;

    await concluirImportacao(tenantId, importacaoId, {
      resultado: MOTIVOS_DE_RECUSA.has(motivo)
        ? RESULTADOS_DA_IMPORTACAO.RECUSADA
        : RESULTADOS_DA_IMPORTACAO.FALHA,
      motivo,
    });

    if (conhecido) {
      throw erroPublicoDaImportacao(erro);
    }

    console.error(`[conhecimento] importação ${importacaoId} (tenant ${tenantId}): falha_interna`);

    throw erro;
  }
}

/**
 * Reimporta o documento de origem `url` pela URL guardada.
 *
 * @param {{ tenantId: string, usuarioId: string | null, documentoId: string }} pedido
 * @param {DependenciasDaImportacao} [dependencias]
 */
export async function reimportarPagina({ tenantId, usuarioId, documentoId }, dependencias) {
  const naoEncontrado = () => erroNaoEncontrado(MENSAGENS_DA_IMPORTACAO.NAO_ENCONTRADO);

  if (!uuidSchema.safeParse(documentoId).success) {
    throw naoEncontrado();
  }

  const documento = await buscarDocumento(tenantId, documentoId);

  if (!documento) {
    throw naoEncontrado();
  }

  if (documento.origem !== ORIGENS_DO_DOCUMENTO.URL || !documento.url) {
    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: MENSAGENS_DA_IMPORTACAO.NAO_E_DE_URL,
      details: { motivo: 'nao_e_de_url' },
    });
  }

  return importarPagina({ tenantId, usuarioId, url: documento.url }, dependencias);
}
