/**
 * @file Validação de tipos MIME, extensões e magic bytes aceitos no armazenamento privado.
 */
import { Buffer } from 'node:buffer';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  ASSINATURA_DE_TEXTO,
  ASSINATURAS,
  BYTES_DA_ASSINATURA,
  DISPOSICOES,
  GRUPOS_DE_TIPO,
  RECUSAS,
  TETO_POR_ARQUIVO_BYTES,
  TIPOS_ACEITOS,
  TIPOS_SOB_PEDIDO,
} from './constants.js';

/** Byte nulo: texto puro não tem. */
const BYTE_NULO = 0;

/**
 * Varredura simples do arquivo recebido (C5): o arquivo é não confiável. Confere
 * o MIME contra a lista, a extensão do nome contra o MIME, o tamanho contra o
 * teto e os bytes iniciais contra a assinatura do tipo.
 */

/**
 * 400 `VALIDATION_ERROR` de arquivo recusado. `details.motivo` diz o porquê,
 * em código estável (`RECUSAS`), para quem chama decidir sem ler a mensagem.
 *
 * @param {string} campo
 * @param {string} motivo  valor de `RECUSAS`
 * @param {string} mensagem
 */
export function erroDeArquivoRecusado(campo, motivo, mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: mensagem,
    fields: { [campo]: [mensagem] },
    details: { motivo },
  });
}

/**
 * MIME sem parâmetros e em minúsculas: `audio/ogg; codecs=opus` → `audio/ogg`.
 *
 * @param {unknown} mime
 * @returns {string}
 */
export function normalizarMime(mime) {
  if (typeof mime !== 'string') {
    return '';
  }

  return mime.split(';')[0].trim().toLowerCase();
}

/**
 * A definição do tipo (grupo, extensões e assinatura), da lista geral ou da sob pedido.
 *
 * @param {string} mime  já normalizado
 */
export function definicaoDoTipo(mime) {
  if (Object.hasOwn(TIPOS_ACEITOS, mime)) {
    return TIPOS_ACEITOS[mime];
  }

  return Object.hasOwn(TIPOS_SOB_PEDIDO, mime) ? TIPOS_SOB_PEDIDO[mime] : undefined;
}

/**
 * O MIME normalizado, se está na lista (ou entre os `sobPedido` que o módulo pediu e que
 * existem em `TIPOS_SOB_PEDIDO`); senão lança 400.
 *
 * @param {unknown} mime
 * @param {readonly string[]} [sobPedido]
 * @returns {string}
 */
export function validarMime(mime, sobPedido = []) {
  const normalizado = normalizarMime(mime);
  const pedido = sobPedido.includes(normalizado) && Object.hasOwn(TIPOS_SOB_PEDIDO, normalizado);

  if (!Object.hasOwn(TIPOS_ACEITOS, normalizado) && !pedido) {
    throw erroDeArquivoRecusado('mime', RECUSAS.TIPO_NAO_ACEITO, 'Tipo de arquivo não aceito.');
  }

  return normalizado;
}

/**
 * Se o nome tem extensão, ela tem de ser uma das esperadas para o MIME.
 *
 * @param {string} mime  já normalizado
 * @param {string | undefined | null} nome
 */
export function validarExtensao(mime, nome) {
  if (nome === undefined || nome === null || nome === '') {
    return;
  }

  const ponto = String(nome).lastIndexOf('.');

  if (ponto < 0) {
    return;
  }

  const extensao = String(nome)
    .slice(ponto + 1)
    .trim()
    .toLowerCase();

  if (!definicaoDoTipo(mime)?.extensoes.includes(extensao)) {
    throw erroDeArquivoRecusado(
      'nome',
      RECUSAS.EXTENSAO_NAO_BATE,
      'A extensão do arquivo não corresponde ao tipo informado.',
    );
  }
}

/**
 * Lança 400 se o tamanho passa do teto por arquivo.
 *
 * @param {number} tamanho
 */
export function validarTamanho(tamanho) {
  if (tamanho > TETO_POR_ARQUIVO_BYTES) {
    throw erroDeArquivoRecusado(
      'tamanho',
      RECUSAS.ACIMA_DO_TETO,
      'O arquivo passa do tamanho máximo permitido.',
    );
  }
}

/**
 * @param {Uint8Array} inicio
 * @param {{ posicao: number, bytes: number[], mascara?: number[] }} trecho
 */
function trechoBate(inicio, { posicao, bytes, mascara }) {
  if (inicio.length < posicao + bytes.length) {
    return false;
  }

  return bytes.every((esperado, indice) => {
    const lido = inicio[posicao + indice];
    const filtro = mascara?.[indice];

    return (filtro === undefined ? lido : lido & filtro) === esperado;
  });
}

/**
 * Os bytes batem com o tipo? Com número mágico, confere os bytes iniciais; texto puro
 * (`ASSINATURA_DE_TEXTO`) não pode ter byte nulo. Lança 400 se não.
 *
 * @param {Uint8Array} conteudo
 * @param {string} assinatura
 */
export function conteudoBate(conteudo, assinatura) {
  if (assinatura === ASSINATURA_DE_TEXTO) {
    return !conteudo.includes(BYTE_NULO);
  }

  const inicio = Buffer.from(conteudo.subarray(0, BYTES_DA_ASSINATURA));
  const alternativas = ASSINATURAS[/** @type {keyof typeof ASSINATURAS} */ (assinatura)];

  return alternativas.some((trechos) => trechos.every((trecho) => trechoBate(inicio, trecho)));
}

/**
 * Os bytes iniciais batem com a assinatura do MIME? Lança 400 se não.
 *
 * @param {string} mime  já normalizado
 * @param {Uint8Array} conteudo
 */
export function conferirAssinatura(mime, conteudo) {
  if (conteudo.length === 0) {
    throw erroDeArquivoRecusado('conteudo', RECUSAS.SEM_CONTEUDO, 'O arquivo está vazio.');
  }

  const bate = conteudoBate(conteudo, /** @type {string} */ (definicaoDoTipo(mime)?.assinatura));

  if (!bate) {
    throw erroDeArquivoRecusado(
      'conteudo',
      RECUSAS.ASSINATURA_NAO_BATE,
      'O conteúdo do arquivo não corresponde ao tipo informado.',
    );
  }
}

/**
 * `inline` para imagem, áudio e vídeo; `attachment` para documento.
 *
 * @param {string} mime  já normalizado
 */
export function disposicaoDoMime(mime) {
  return definicaoDoTipo(mime)?.grupo === GRUPOS_DE_TIPO.DOCUMENTO
    ? DISPOSICOES.ANEXO
    : DISPOSICOES.INLINE;
}

/**
 * Lê o conteúdo inteiro (buffer ou stream) contando os bytes; passa do teto,
 * para de ler, descarta o stream e lança 400. Nunca confia no tamanho
 * informado. O teto é pequeno (16 MB), então o arquivo cabe na memória.
 *
 * @param {{ buffer?: Uint8Array, stream?: AsyncIterable<Uint8Array | string> & { destroy?: (erro?: Error) => void } }} origem
 * @returns {Promise<Buffer>}
 */
export async function lerConteudo({ buffer, stream }) {
  if (buffer !== undefined) {
    if (!(buffer instanceof Uint8Array)) {
      throw erroDeArquivoRecusado(
        'conteudo',
        RECUSAS.SEM_CONTEUDO,
        'Conteúdo do arquivo inválido.',
      );
    }

    validarTamanho(buffer.length);

    return Buffer.from(buffer);
  }

  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    throw erroDeArquivoRecusado('conteudo', RECUSAS.SEM_CONTEUDO, 'Conteúdo do arquivo ausente.');
  }

  /** @type {Buffer[]} */
  const pedacos = [];
  let total = 0;

  for await (const pedaco of stream) {
    const bytes = typeof pedaco === 'string' ? Buffer.from(pedaco) : Buffer.from(pedaco);

    total += bytes.length;

    if (total > TETO_POR_ARQUIVO_BYTES) {
      stream.destroy?.();
      validarTamanho(total);
    }

    pedacos.push(bytes);
  }

  return Buffer.concat(pedacos, total);
}
