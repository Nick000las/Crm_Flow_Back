/**
 * @file SERVICE: envio, lista, estado, exclusão e reprocessamento dos documentos da base de
 * conhecimento (S2-C01, BC-03). Valida o arquivo, guarda o original no C5 e enfileira o
 * processamento (extração, trechos e embeddings no worker).
 */
import { createHash } from 'node:crypto';

import { excluirArquivo, guardarArquivo } from '#core/armazenamento/armazenamento.js';
import { erroDeArquivoRecusado } from '#core/armazenamento/tipos.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { invalidarConhecimentoDoTenant } from '#modules/nucleo/atendimento/conhecimento/busca-hibrida/busca-hibrida.publico.js';
import { MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { uuidSchema } from '#shared/validators/index.js';

import {
  atualizarConfiguracaoDoDocumento,
  buscarDocumento,
  buscarIdPorHash,
  contarDocumentos,
  excluirDocumento,
  inserirDocumento,
  listarDocumentos,
  marcarErro,
  novaVersao,
} from '../adapters/documentos.repository.js';
import {
  encerrarFilaDeDocumentos,
  enfileirarDocumento,
} from '../adapters/fila-de-documentos.adapter.js';
import {
  dataDeCalendario,
  diferencasDaConfiguracao,
  situacaoDeUso,
  validoAteDaData,
} from '../configuracao.js';
import {
  CATEGORIAS_DO_DOCUMENTO,
  ESTADOS_DO_DOCUMENTO,
  LIMITES_DOS_DOCUMENTOS,
  MENSAGENS_DOS_DOCUMENTOS,
  MIMES_SOB_PEDIDO,
  MOTIVOS_DE_ERRO,
  TIPOS_DE_DOCUMENTO,
} from '../constants.js';
import { detectarTipo, sanearNome } from '../deteccao.js';
import { LIMITES_DA_IMPORTACAO } from '../importacao-url/constants.js';

/**
 * - O tipo vem do conteúdo (`deteccao.js`), não da extensão nem do MIME do navegador; a
 *   extensão do nome tem de bater. O C5 confere de novo a assinatura.
 * - Mesmo conteúdo (SHA-256) no tenant: 409 com o id do documento que já existe.
 * - Fila fora do ar: o documento fica `erro` com `fila_indisponivel` (o original está guardado;
 *   reprocessar resolve) e a resposta é 201.
 * - Logs só com ids e códigos: nunca o nome nem o texto do documento.
 *
 * @typedef {import('../adapters/documentos.repository.js').DocumentoSalvo} DocumentoSalvo
 */

/**
 * O documento como a API devolve (sem `arquivoId` nem hash).
 *
 * @param {DocumentoSalvo} documento
 */
export function documentoParaApi(documento) {
  return {
    id: documento.id,
    nome: documento.nome,
    tipo: documento.tipo,
    tamanhoBytes: documento.tamanhoBytes,
    estado: documento.estado,
    motivoErro: documento.motivoErro,
    versao: documento.versao,
    paginas: documento.paginas,
    totalTrechos: documento.totalTrechos,
    totalTokens: documento.totalTokens,
    criadoEm: documento.criadoEm,
    atualizadoEm: documento.atualizadoEm,
    processadoEm: documento.processadoEm,
    origem: documento.origem,
    url: documento.url,
    urlCanonica: documento.urlCanonica,
    importadoEm: documento.importadoEm,
    // S2-C05: a validade vai como AAAA-MM-DD (dia do produto); `situacao` diz se está vigente,
    // vencido ou arquivado, para a tela destacar o que já não deve responder.
    validoAte: dataDeCalendario(documento.validoAte),
    arquivadoEm: documento.arquivadoEm ?? null,
    categoria: documento.categoria ?? CATEGORIAS_DO_DOCUMENTO.GERAL,
    situacao: situacaoDeUso(documento, new Date()),
  };
}

const erroDocumentoNaoEncontrado = () => erroNaoEncontrado(MENSAGENS_DOS_DOCUMENTOS.NAO_ENCONTRADO);

/** @param {unknown} id */
function validarId(id) {
  if (!uuidSchema.safeParse(id).success) {
    throw erroDocumentoNaoEncontrado();
  }
}

/** @param {string} documentoId */
function erroDuplicado(documentoId) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: MENSAGENS_DOS_DOCUMENTOS.DUPLICADO,
    fields: { arquivo: [MENSAGENS_DOS_DOCUMENTOS.DUPLICADO] },
    details: { documentoId },
  });
}

/** @param {Buffer} buffer */
function validarTamanho(buffer) {
  if (buffer.length === 0) {
    throw erroDeArquivoRecusado('arquivo', 'sem_conteudo', MENSAGENS_DOS_DOCUMENTOS.VAZIO);
  }

  if (buffer.length > LIMITES_DOS_DOCUMENTOS.TAMANHO_MAXIMO_BYTES) {
    throw erroDeArquivoRecusado('arquivo', 'acima_do_teto', MENSAGENS_DOS_DOCUMENTOS.GRANDE);
  }
}

/**
 * Põe a versão na fila; sem fila, marca `erro` (`fila_indisponivel`).
 *
 * @param {string} tenantId
 * @param {DocumentoSalvo} documento
 * @returns {Promise<DocumentoSalvo>}
 */
export async function enfileirarOuMarcar(tenantId, documento) {
  try {
    await enfileirarDocumento({ tenantId, documentoId: documento.id, versao: documento.versao });

    return documento;
  } catch {
    console.error(
      `[conhecimento] documento ${documento.id} (tenant ${tenantId}): fila_indisponivel`,
    );

    await marcarErro(tenantId, documento.id, documento.versao, MOTIVOS_DE_ERRO.FILA_INDISPONIVEL);

    return (await buscarDocumento(tenantId, documento.id)) ?? documento;
  }
}

/**
 * Envio (multipart já lido pelo controller).
 *
 * @param {{ tenantId: string, usuarioId: string | null,
 *   arquivo: { buffer: Buffer, nome: string | undefined }, validoAte?: string | null }} envio
 *   `validoAte` (AAAA-MM-DD, já validado) é a validade com que o documento nasce (S3-F07)
 */
export async function enviarDocumento({ tenantId, usuarioId, arquivo, validoAte = null }) {
  validarTamanho(arquivo.buffer);

  const { tipo, bytes } = detectarTipo(arquivo.buffer);
  const nome = sanearNome(arquivo.nome, tipo);
  const hash = createHash('sha256').update(bytes).digest('hex');
  const existente = await buscarIdPorHash(tenantId, hash);

  if (existente) {
    throw erroDuplicado(existente);
  }

  if ((await contarDocumentos(tenantId)) >= LIMITES_DOS_DOCUMENTOS.DOCUMENTOS_POR_TENANT) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: MENSAGENS_DOS_DOCUMENTOS.LIMITE_DE_DOCUMENTOS,
      details: { limite: LIMITES_DOS_DOCUMENTOS.DOCUMENTOS_POR_TENANT },
    });
  }

  const { arquivoId, estado } = await guardarArquivo({
    tenantId,
    modulo: MODULO_ATENDIMENTO,
    mime: TIPOS_DE_DOCUMENTO[tipo].mime,
    nome,
    buffer: bytes,
    tiposSobPedido: MIMES_SOB_PEDIDO,
  });

  if (estado !== 'disponivel') {
    await excluirArquivo({ tenantId, arquivoId });

    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: MENSAGENS_DOS_DOCUMENTOS.ARMAZENAMENTO_INDISPONIVEL,
    });
  }

  const documento = await inserirDocumento(tenantId, {
    nome,
    tipo,
    tamanhoBytes: bytes.length,
    hash,
    arquivoId,
    enviadoPor: usuarioId,
    validoAte: validoAteDaData(validoAte),
    validoAteTexto: validoAte,
  });

  if (!documento) {
    // Outro envio do mesmo conteúdo ganhou a corrida: não deixa o original órfão.
    await excluirArquivo({ tenantId, arquivoId });

    throw erroDuplicado((await buscarIdPorHash(tenantId, hash)) ?? '');
  }

  return documentoParaApi(await enfileirarOuMarcar(tenantId, documento));
}

/**
 * @param {string} tenantId
 */
export async function listarDocumentosDaBase(tenantId) {
  const documentos = await listarDocumentos(tenantId);

  return {
    itens: documentos.map(documentoParaApi),
    limites: {
      paginasImportadas: LIMITES_DA_IMPORTACAO.PAGINAS_POR_TENANT,
      importacoesPorHora: LIMITES_DA_IMPORTACAO.IMPORTACOES_POR_HORA,
      documentos: LIMITES_DOS_DOCUMENTOS.DOCUMENTOS_POR_TENANT,
      tamanhoMaximoBytes: LIMITES_DOS_DOCUMENTOS.TAMANHO_MAXIMO_BYTES,
      paginasMaximas: LIMITES_DOS_DOCUMENTOS.PAGINAS_MAXIMAS,
      tipos: Object.keys(TIPOS_DE_DOCUMENTO),
    },
  };
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
export async function obterDocumento(tenantId, id) {
  validarId(id);

  const documento = await buscarDocumento(tenantId, id);

  if (!documento) {
    throw erroDocumentoNaoEncontrado();
  }

  return documentoParaApi(documento);
}

/**
 * Apaga o documento e os trechos (CASCADE) e exclui o original no C5 depois do commit (se o
 * provedor falhar, o C5 deixa a exclusão pendente e tenta de novo). Job em andamento para esse
 * documento não grava: a linha sumiu.
 *
 * @param {string} tenantId
 * @param {string} id
 */
export async function excluirDocumentoDaBase(tenantId, id) {
  validarId(id);

  const removido = await excluirDocumento(tenantId, id);

  if (!removido) {
    throw erroDocumentoNaoEncontrado();
  }

  if (removido.arquivoId) {
    await excluirArquivo({ tenantId, arquivoId: removido.arquivoId });
  }

  return { id };
}

/**
 * Reprocessa (nova versão e novo job). Em `enviado`/`processando` recente: 409, para não
 * pagar duas vezes pelo mesmo trabalho; parado há mais de 15 minutos (job perdido), libera.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ agora?: Date }} [opcoes]
 */
export async function reprocessarDocumento(tenantId, id, { agora = new Date() } = {}) {
  validarId(id);

  const atual = await buscarDocumento(tenantId, id);

  if (!atual) {
    throw erroDocumentoNaoEncontrado();
  }

  const emAndamento =
    atual.estado === ESTADOS_DO_DOCUMENTO.ENVIADO ||
    atual.estado === ESTADOS_DO_DOCUMENTO.PROCESSANDO;
  const parado =
    agora.getTime() - new Date(atual.atualizadoEm).getTime() >
    LIMITES_DOS_DOCUMENTOS.PROCESSAMENTO_TRAVADO_MS;

  if (emAndamento && !parado) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: MENSAGENS_DOS_DOCUMENTOS.EM_PROCESSAMENTO,
      details: { estado: atual.estado },
    });
  }

  const documento = await novaVersao(tenantId, id);

  if (!documento) {
    throw erroDocumentoNaoEncontrado();
  }

  return documentoParaApi(await enfileirarOuMarcar(tenantId, documento));
}

/** Fecha o produtor da fila (encerramento do servidor). */
export function encerrarFilaDosDocumentos() {
  return encerrarFilaDeDocumentos();
}

/**
 * S2-C05: a validade, o arquivamento e a categoria de um documento (DONO). Sem mudança, não grava
 * nem audita. Com mudança, grava e audita cada campo que mudou e invalida o cache de "tem documento
 * ativo" do tenant, para a busca do bot ver a mudança na mesma hora.
 *
 * @param {string} tenantId
 * @param {string | null} usuarioId
 * @param {string} id
 * @param {{ validoAte: string | null, arquivado: boolean, categoria: string }} pedido
 * @param {{ agora?: Date }} [opcoes]
 */
export async function editarConfiguracaoDoDocumento(
  tenantId,
  usuarioId,
  id,
  pedido,
  { agora = new Date() } = {},
) {
  validarId(id);

  const atual = await buscarDocumento(tenantId, id);

  if (!atual) {
    throw erroDocumentoNaoEncontrado();
  }

  const linhas = diferencasDaConfiguracao(atual, pedido);

  if (linhas.length === 0) {
    return documentoParaApi(atual);
  }

  const atualizado = await atualizarConfiguracaoDoDocumento(
    tenantId,
    id,
    {
      validoAte: validoAteDaData(pedido.validoAte),
      arquivadoEm: pedido.arquivado ? (atual.arquivadoEm ?? agora) : null,
      categoria: pedido.categoria,
    },
    { usuarioId, nome: atual.nome, linhas },
  );

  if (!atualizado) {
    throw erroDocumentoNaoEncontrado();
  }

  await invalidarConhecimentoDoTenant(tenantId);

  return documentoParaApi(atualizado);
}
