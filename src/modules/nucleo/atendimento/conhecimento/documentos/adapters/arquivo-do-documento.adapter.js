/**
 * @file ADAPTER: lê pelo C5 os bytes do original de um documento da base de conhecimento (URL
 * assinada com o ator `sistema` e download com teto), para o job de processamento.
 */
import { Buffer } from 'node:buffer';

import { urlAssinada } from '#core/armazenamento/armazenamento.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { LEITURA_DO_ARQUIVO, LIMITES_DOS_DOCUMENTOS } from '../constants.js';

/**
 * Erro da leitura: `transitorio` diz se vale tentar de novo (rede, 5xx, armazenamento fora);
 * arquivo inexistente, indisponível ou negado é definitivo.
 */
export class ErroDeLeitura extends Error {
  /** @param {string} codigo @param {boolean} transitorio */
  constructor(codigo, transitorio) {
    super(`leitura do documento: ${codigo}`);
    this.name = 'ErroDeLeitura';
    this.codigo = codigo;
    this.transitorio = transitorio;
  }
}

/** O ator `sistema` nasce só no servidor; o gancho do atendimento o libera no próprio tenant. */
const ORIGEM_DO_ATOR = 'sistema';
const PAPEL_DO_ATOR = 'BOT';

/**
 * @param {{ tenantId: string, arquivoId: string }} pedido
 * @returns {Promise<Buffer>}
 */
export async function lerOriginal({ tenantId, arquivoId }) {
  let url;

  try {
    ({ url } = await urlAssinada({
      tenantId,
      arquivoId,
      ator: { tenantId, usuarioId: '', papel: PAPEL_DO_ATOR, origem: ORIGEM_DO_ATOR },
    }));
  } catch (erro) {
    const definitivo =
      erro instanceof AppError && erro.statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR;

    throw new ErroDeLeitura(
      definitivo ? 'arquivo_indisponivel' : 'armazenamento_fora',
      !definitivo,
    );
  }

  let resposta;

  try {
    resposta = await globalThis.fetch(url, {
      signal: globalThis.AbortSignal.timeout(LEITURA_DO_ARQUIVO.TIMEOUT_MS),
    });
  } catch {
    throw new ErroDeLeitura('rede', true);
  }

  if (!resposta.ok) {
    const transitorio = resposta.status >= HTTP_STATUS.INTERNAL_SERVER_ERROR;

    throw new ErroDeLeitura(`http_${resposta.status}`, transitorio);
  }

  const conteudo = Buffer.from(await resposta.arrayBuffer());

  if (conteudo.length > LIMITES_DOS_DOCUMENTOS.TAMANHO_MAXIMO_BYTES) {
    throw new ErroDeLeitura('acima_do_limite', false);
  }

  return conteudo;
}
