/**
 * @file Cliente HTTP da Graph API do WhatsApp Business para mídia e envio.
 */
import { Readable } from 'node:stream';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { GRAPH_API } from '../constants.js';

/**
 * ADAPTER: Graph API da Meta (WhatsApp Cloud API), para a mídia recebida.
 * `fetch` nativo com timeout, como o provedor de CNPJ do CRM. O token vai só
 * no cabeçalho e nunca sai em log nem em mensagem de erro.
 *
 * Erro sai como `ErroDaGraph`: `transitorio` diz se vale tentar de novo
 * (rede, timeout, 429, 5xx); `codigo` é só o status ou o nome do erro.
 */

export class ErroDaGraph extends Error {
  /**
   * @param {string} codigo
   * @param {boolean} transitorio
   * @param {unknown} [cause]
   */
  constructor(codigo, transitorio, cause) {
    super(`Graph API: ${codigo}`, { cause });
    this.name = 'ErroDaGraph';
    this.codigo = codigo;
    this.transitorio = transitorio;
  }
}

/** @param {number} status */
const statusTransitorio = (status) =>
  status === HTTP_STATUS.TOO_MANY_REQUESTS || status >= HTTP_STATUS.INTERNAL_SERVER_ERROR;

/**
 * GET autenticado com timeout. Resposta fora de 2xx lança.
 *
 * @param {string} url
 * @param {string} token
 */
async function pedir(url, token) {
  let resposta;

  try {
    // `globalThis` na hora da chamada: o teste troca por um falso.
    resposta = await globalThis.fetch(url, {
      headers: { authorization: `Bearer ${token}` },
      signal: globalThis.AbortSignal.timeout(GRAPH_API.TIMEOUT_MS),
    });
  } catch (erro) {
    throw new ErroDaGraph(/** @type {Error} */ (erro)?.name ?? 'rede', true, erro);
  }

  if (!resposta.ok) {
    throw new ErroDaGraph(`http_${resposta.status}`, statusTransitorio(resposta.status));
  }

  // Redirecionamento para fora do https não é seguido em silêncio.
  if (resposta.url && new URL(resposta.url).protocol !== GRAPH_API.PROTOCOLO_ACEITO) {
    throw new ErroDaGraph('redirecionamento_sem_https', false);
  }

  return resposta;
}

/**
 * Metadados da mídia: a URL temporária de download, o MIME e o tamanho.
 *
 * @param {{ graphUrl: string, mediaId: string, token: string }} pedido
 * @returns {Promise<{ url: unknown, mimeType: unknown, tamanho: unknown }>}
 */
export async function buscarMetadadosDaMidia({ graphUrl, mediaId, token }) {
  const resposta = await pedir(`${graphUrl}/${encodeURIComponent(mediaId)}`, token);
  let corpo;

  try {
    corpo = await resposta.json();
  } catch (erro) {
    throw new ErroDaGraph('json_invalido', true, erro);
  }

  return { url: corpo?.url, mimeType: corpo?.mime_type, tamanho: corpo?.file_size };
}

/**
 * Abre o download da mídia. `tamanho` é o `content-length` (se veio).
 *
 * @param {{ url: string, token: string }} pedido
 * @returns {Promise<{ stream: Readable, tamanho: number | null }>}
 */
export async function abrirDownloadDaMidia({ url, token }) {
  const resposta = await pedir(url, token);

  if (!resposta.body) {
    throw new ErroDaGraph('sem_corpo', true);
  }

  const cabecalho = Number(resposta.headers.get('content-length'));

  return {
    stream: Readable.fromWeb(/** @type {any} */ (resposta.body)),
    tamanho: Number.isFinite(cabecalho) && cabecalho > 0 ? cabecalho : null,
  };
}
