/**
 * @file Cliente HTTP da Graph API do WhatsApp Business para mídia e envio.
 */
import { Blob } from 'node:buffer';
import { Readable } from 'node:stream';

import { COMPONENTE_EXTERNO, registrarResultadoExterno } from '#core/status/sinais.js';
import { HTTP_STATUS, TIME_UNITS } from '#shared/constants/index.js';

import { GRAPH_API } from '../constants.js';

/**
 * ADAPTER: Graph API da Meta (WhatsApp Cloud API), para a mídia recebida.
 * `fetch` nativo com timeout, como o provedor de CNPJ do CRM. O token vai só
 * no cabeçalho e nunca sai em log nem em mensagem de erro.
 *
 * Erro sai como `ErroDaGraph`: `transitorio` diz se vale tentar de novo
 * (rede, timeout, 429, 5xx); `codigo` é só o status ou o nome do erro.
 *
 * Envio (C9, S1-A01): `enviarMensagemPelaGraph` (POST JSON em
 * `/{phone_number_id}/messages`) e `subirMidiaPelaGraph` (upload em
 * `/{phone_number_id}/media`). Nesses, o `ErroDaGraph` traz também os
 * `detalhes` que o adaptador de canal traduz para o código do C9: status
 * HTTP, `error.code`/`error_subcode` lidos do corpo da Meta (nunca a
 * mensagem, que pode ter dado pessoal), o `Retry-After` e se a falha foi
 * na conexão, antes de o pedido sair.
 */

/**
 * @typedef {{
 *   status?: number,
 *   codigoMeta?: number,
 *   subcodigoMeta?: number,
 *   tentarAposMs?: number,
 *   antesDoEnvio?: boolean,
 *   corpoIlegivel?: boolean,
 * }} DetalhesDaGraph
 */

export class ErroDaGraph extends Error {
  /**
   * @param {string} codigo
   * @param {boolean} transitorio
   * @param {unknown} [cause]
   * @param {DetalhesDaGraph} [detalhes]
   */
  constructor(codigo, transitorio, cause, detalhes = {}) {
    super(`Graph API: ${codigo}`, { cause });
    this.name = 'ErroDaGraph';
    this.codigo = codigo;
    this.transitorio = transitorio;
    this.detalhes = Object.freeze({ ...detalhes });
  }
}

/**
 * Sinal para a página de status (M4): só rede e 5xx são queda da Meta; 4xx
 * (token, número, template) e 429 (limite do número) são do tenant.
 *
 * @param {number | null} status  `null` = falha de rede
 */
const sinalDaMeta = (status) =>
  void registrarResultadoExterno(
    COMPONENTE_EXTERNO.WHATSAPP,
    status !== null && status < HTTP_STATUS.INTERNAL_SERVER_ERROR,
  );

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
    sinalDaMeta(null);

    throw new ErroDaGraph(/** @type {Error} */ (erro)?.name ?? 'rede', true, erro);
  }

  sinalDaMeta(resposta.status);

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

/** Partes fixas da Cloud API no envio (C9). */
const ENVIO = Object.freeze({
  PRODUTO: 'whatsapp',
  CAMINHO_MENSAGENS: 'messages',
  CAMINHO_MIDIA: 'media',
  CAMINHO_TEMPLATES: 'message_templates',
});

/**
 * Erros de conexão do Node em que o pedido com certeza não saiu (DNS,
 * conexão recusada). Timeout ou conexão cortada no meio não entram: o pedido
 * pode ter chegado à Meta.
 */
const CONEXAO_ANTES_DO_ENVIO = Object.freeze([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/** @param {unknown} erro */
function codigoDaConexao(erro) {
  const causa = /** @type {{ cause?: { code?: unknown } }} */ (erro ?? {}).cause;

  return typeof causa?.code === 'string' ? causa.code : null;
}

/**
 * `Retry-After` em segundos ou data HTTP → ms; ausente ou inválido → indefinido.
 *
 * @param {string | null} valor
 * @param {number} agora
 */
export function esperaDoRetryAfter(valor, agora = Date.now()) {
  if (!valor) {
    return undefined;
  }

  const segundos = Number(valor);

  if (Number.isFinite(segundos) && segundos >= 0) {
    return segundos * TIME_UNITS.MILLISECONDS_PER_SECOND;
  }

  const data = Date.parse(valor);

  return Number.isNaN(data) ? undefined : Math.max(0, data - agora);
}

/** @param {unknown} valor */
const numeroOuIndefinido = (valor) => {
  const numero = typeof valor === 'string' && valor.trim() !== '' ? Number(valor) : valor;

  return typeof numero === 'number' && Number.isInteger(numero) ? numero : undefined;
};

/**
 * Lê só `error.code` e `error.error_subcode` do corpo de erro da Meta.
 *
 * @param {Response} resposta
 */
async function codigosDoErroDaMeta(resposta) {
  try {
    const corpo = await resposta.json();
    const erro = corpo?.error;

    return {
      codigoMeta: numeroOuIndefinido(erro?.code),
      subcodigoMeta: numeroOuIndefinido(erro?.error_subcode),
    };
  } catch {
    return {};
  }
}

/**
 * POST autenticado com timeout, sem seguir redirecionamento. Resposta fora
 * de 2xx lança `ErroDaGraph` com os detalhes; 2xx devolve o JSON (ou lança
 * com `corpoIlegivel`).
 *
 * @param {string} url
 * @param {string} token
 * @param {{ corpo: string | FormData, json: boolean }} envio
 */
async function postar(url, token, { corpo, json }) {
  let resposta;

  try {
    resposta = await globalThis.fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(json ? { 'content-type': 'application/json' } : {}),
      },
      body: corpo,
      redirect: 'error',
      signal: globalThis.AbortSignal.timeout(GRAPH_API.TIMEOUT_MS),
    });
  } catch (erro) {
    const conexao = codigoDaConexao(erro);
    const antesDoEnvio = conexao !== null && CONEXAO_ANTES_DO_ENVIO.includes(conexao);
    const nome = /** @type {Error} */ (erro)?.name;

    sinalDaMeta(null);

    throw new ErroDaGraph(conexao ?? nome ?? 'rede', true, erro, { antesDoEnvio });
  }

  sinalDaMeta(resposta.status);

  if (!resposta.ok) {
    const detalhes = {
      status: resposta.status,
      tentarAposMs: esperaDoRetryAfter(resposta.headers.get('retry-after')),
      ...(await codigosDoErroDaMeta(resposta)),
    };

    throw new ErroDaGraph(
      `http_${resposta.status}`,
      statusTransitorio(resposta.status),
      undefined,
      detalhes,
    );
  }

  try {
    return await resposta.json();
  } catch (erro) {
    throw new ErroDaGraph('json_invalido', true, erro, {
      status: resposta.status,
      corpoIlegivel: true,
    });
  }
}

/**
 * @param {string} graphUrl
 * @param {string} phoneNumberId
 * @param {string} caminho
 */
const urlDoNumero = (graphUrl, phoneNumberId, caminho) =>
  `${graphUrl}/${encodeURIComponent(phoneNumberId)}/${caminho}`;

/**
 * POST JSON em `/{phone_number_id}/messages`: envio, "lida" e "digitando".
 * Devolve o corpo da resposta da Meta (ex.: `{ messages: [{ id }] }`).
 *
 * @param {{ graphUrl: string, phoneNumberId: string, token: string, corpo: object }} pedido
 * @returns {Promise<any>}
 */
export function enviarMensagemPelaGraph({ graphUrl, phoneNumberId, token, corpo }) {
  return postar(urlDoNumero(graphUrl, phoneNumberId, ENVIO.CAMINHO_MENSAGENS), token, {
    corpo: JSON.stringify(corpo),
    json: true,
  });
}

/**
 * Upload de mídia em `/{phone_number_id}/media` (multipart). Devolve o `id`
 * da mídia na Meta, para enviar a mensagem por `id`.
 *
 * @param {{ graphUrl: string, phoneNumberId: string, token: string, mime: string, nome: string, conteudo: Uint8Array }} pedido
 * @returns {Promise<{ id: string }>}
 */
export async function subirMidiaPelaGraph({
  graphUrl,
  phoneNumberId,
  token,
  mime,
  nome,
  conteudo,
}) {
  const formulario = new globalThis.FormData();

  formulario.append('messaging_product', ENVIO.PRODUTO);
  formulario.append('type', mime);
  formulario.append('file', new Blob([conteudo], { type: mime }), nome);

  const corpo = await postar(urlDoNumero(graphUrl, phoneNumberId, ENVIO.CAMINHO_MIDIA), token, {
    corpo: formulario,
    json: false,
  });

  if (typeof corpo?.id !== 'string' || corpo.id.length === 0) {
    throw new ErroDaGraph('sem_id_da_midia', true, undefined, { corpoIlegivel: true });
  }

  return { id: corpo.id };
}

/**
 * Cria um template na WABA: POST JSON em `/{waba_id}/message_templates` (S1-F01, C10). O template
 * é da WABA, não do número. Devolve o corpo da Meta (`{ id, status, category }`).
 *
 * @param {{ graphUrl: string, wabaId: string, token: string, corpo: object }} pedido
 * @returns {Promise<any>}
 */
export function criarTemplatePelaGraph({ graphUrl, wabaId, token, corpo }) {
  return postar(urlDoNumero(graphUrl, wabaId, ENVIO.CAMINHO_TEMPLATES), token, {
    corpo: JSON.stringify(corpo),
    json: true,
  });
}

/**
 * Edita um template já criado na Meta (reenvio de um rejeitado): POST JSON em `/{template_id}`
 * com `components` e `category`. Devolve o corpo da Meta (`{ success }`).
 *
 * @param {{ graphUrl: string, templateId: string, token: string, corpo: object }} pedido
 * @returns {Promise<any>}
 */
export function editarTemplatePelaGraph({ graphUrl, templateId, token, corpo }) {
  return postar(`${graphUrl}/${encodeURIComponent(templateId)}`, token, {
    corpo: JSON.stringify(corpo),
    json: true,
  });
}
