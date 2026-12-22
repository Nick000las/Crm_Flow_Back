/**
 * @file ADAPTER: leituras da Graph API da Meta usadas para conferir a posse do número no cadastro
 * de canais (R-30): os dados do número pelo token informado e a lista de números do WABA. Também
 * lê a qualidade do número (`quality_rating`, S3-D04).
 */
import { HTTP_STATUS } from '#shared/constants/index.js';

import { CONFERENCIA_NA_GRAPH } from '../posse/constants.js';
import { ErroDaGraph } from './graph-api.provider.js';

/**
 * GETs autenticados com o token do canal, no molde do `graph-api.provider.js` (mesmo
 * `ErroDaGraph`, `fetch` nativo lido de `globalThis` na hora, para o teste trocar), mas com
 * timeout curto por `AbortController` e uma nova tentativa só em erro de rede ou 5xx.
 *
 * O token vai só no cabeçalho; nada aqui vai para log, e o erro nunca carrega o corpo da Meta:
 * só o status e o `error.code` numérico (`detalhes.status`, `detalhes.codigoMeta`).
 *
 * Não decide nada do domínio: quem diz se a posse vale é o service do cadastro.
 */

/** @param {number} status */
const statusTransitorio = (status) =>
  status === HTTP_STATUS.TOO_MANY_REQUESTS || status >= HTTP_STATUS.INTERNAL_SERVER_ERROR;

/** Nova tentativa só em rede/timeout ou 5xx; 429 e 4xx voltam na hora. */
const valeTentarDeNovo = (erro) =>
  erro instanceof ErroDaGraph &&
  erro.transitorio &&
  erro.detalhes.status !== HTTP_STATUS.TOO_MANY_REQUESTS;

/**
 * Só `error.code` do corpo de erro da Meta; o resto (mensagem, fbtrace) é descartado.
 *
 * @param {Response} resposta
 */
async function codigoMetaDoErro(resposta) {
  try {
    const codigo = (await resposta.json())?.error?.code;

    return Number.isInteger(codigo) ? codigo : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Um GET com timeout próprio. Fora de 2xx ou JSON ilegível, lança `ErroDaGraph`.
 *
 * @param {string} url
 * @param {string} token
 */
async function lerUmaVez(url, token) {
  const controle = new globalThis.AbortController();
  const relogio = globalThis.setTimeout(() => controle.abort(), CONFERENCIA_NA_GRAPH.TIMEOUT_MS);
  let resposta;

  try {
    resposta = await globalThis.fetch(url, {
      headers: { authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: controle.signal,
    });
  } catch (erro) {
    throw new ErroDaGraph(/** @type {Error} */ (erro)?.name ?? 'rede', true);
  } finally {
    globalThis.clearTimeout(relogio);
  }

  if (!resposta.ok) {
    throw new ErroDaGraph(
      `http_${resposta.status}`,
      statusTransitorio(resposta.status),
      undefined,
      {
        status: resposta.status,
        codigoMeta: await codigoMetaDoErro(resposta),
      },
    );
  }

  try {
    return await resposta.json();
  } catch {
    throw new ErroDaGraph('json_invalido', true, undefined, { corpoIlegivel: true });
  }
}

/**
 * @param {string} url
 * @param {string} token
 */
async function ler(url, token) {
  for (let tentativa = 0; ; tentativa += 1) {
    try {
      return await lerUmaVez(url, token);
    } catch (erro) {
      if (tentativa >= CONFERENCIA_NA_GRAPH.NOVAS_TENTATIVAS || !valeTentarDeNovo(erro)) {
        throw erro;
      }
    }
  }
}

/**
 * `GET /{phone_number_id}?fields=id,display_phone_number,verified_name` com o token informado.
 * 4xx quer dizer que o token não enxerga o número (ou é inválido).
 *
 * @param {{ graphUrl: string, phoneNumberId: string, token: string }} pedido
 * @returns {Promise<{ id: string | null, numeroExibicao: string | null, nomeVerificado: string | null }>}
 */
export async function buscarNumeroNaGraph({ graphUrl, phoneNumberId, token }) {
  const url = new URL(`${graphUrl}/${encodeURIComponent(phoneNumberId)}`);

  url.searchParams.set('fields', CONFERENCIA_NA_GRAPH.CAMPOS_DO_NUMERO);

  const corpo = await ler(url.toString(), token);
  const texto = (valor) => (typeof valor === 'string' && valor !== '' ? valor : null);

  return {
    id: texto(corpo?.id),
    numeroExibicao: texto(corpo?.display_phone_number),
    nomeVerificado: texto(corpo?.verified_name),
  };
}

/**
 * Os ids dos números do WABA (`GET /{waba_id}/phone_numbers?fields=id`), seguindo a paginação
 * pelo cursor `after` (a URL de `paging.next` não é seguida: o host vem da configuração, nunca
 * da resposta). Para em `MAX_PAGINAS`.
 *
 * @param {{ graphUrl: string, wabaId: string, token: string }} pedido
 * @returns {Promise<string[]>}
 */
export async function listarNumerosDoWabaNaGraph({ graphUrl, wabaId, token }) {
  const ids = [];
  let depois = null;

  for (let pagina = 0; pagina < CONFERENCIA_NA_GRAPH.MAX_PAGINAS; pagina += 1) {
    const url = new URL(`${graphUrl}/${encodeURIComponent(wabaId)}/phone_numbers`);

    url.searchParams.set('fields', CONFERENCIA_NA_GRAPH.CAMPOS_DA_LISTA);

    if (depois) {
      url.searchParams.set('after', depois);
    }

    const corpo = await ler(url.toString(), token);
    const dados = Array.isArray(corpo?.data) ? corpo.data : [];

    ids.push(...dados.map((item) => item?.id).filter((id) => typeof id === 'string'));

    const proximo = corpo?.paging?.next ? corpo?.paging?.cursors?.after : null;

    if (typeof proximo !== 'string' || proximo === '' || dados.length === 0) {
      break;
    }

    depois = proximo;
  }

  return ids;
}

/**
 * `GET /{phone_number_id}?fields=<campos>` com o token do canal, para a qualidade do número
 * (S3-D04): devolve o `quality_rating` cru (GREEN, YELLOW, RED, NA) ou `null`. Quem interpreta é
 * o service da qualidade.
 *
 * @param {{ graphUrl: string, phoneNumberId: string, token: string, campos: string }} pedido
 * @returns {Promise<{ qualityRating: string | null }>}
 */
export async function buscarQualidadeNaGraph({ graphUrl, phoneNumberId, token, campos }) {
  const url = new URL(`${graphUrl}/${encodeURIComponent(phoneNumberId)}`);

  url.searchParams.set('fields', campos);

  const corpo = await ler(url.toString(), token);
  const valor = corpo?.quality_rating;

  return { qualityRating: typeof valor === 'string' && valor !== '' ? valor : null };
}
