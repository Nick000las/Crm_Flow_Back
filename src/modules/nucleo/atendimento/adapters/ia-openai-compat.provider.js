/**
 * @file Provedor HTTP compatível com OpenAI para chamadas de LLM no atendimento.
 */
import { HTTP_STATUS } from '#shared/constants/index.js';

import { IA_PROVEDOR } from '../constants.js';

/**
 * ADAPTER: provedor de IA compatível com a API da OpenAI (`/chat/completions` e `/audio/transcriptions`):
 * OpenAI em produção, Groq nos testes. `fetch` nativo com timeout, como o
 * provedor de CNPJ do CRM.
 *
 * Só `services/ia.service.js` importa este arquivo (C6: toda chamada à IA
 * passa por um ponto só, que registra o uso). Nunca grava nem loga o que vai
 * ou volta: o erro leva só um código (o status ou o nome do erro), e a chave
 * vai só no cabeçalho.
 *
 * Erro sai como `ErroDaIA`: `transitorio` diz se vale tentar de novo (rede,
 * timeout, 429, 5xx); 4xx é definitivo.
 *
 * @typedef {{ role: string, content: string | Record<string, unknown>[] }} MensagemDaIA  `content` em
 *   partes (texto e `image_url`) só na leitura de imagens (S2-D05)
 * @typedef {{
 *   texto: string, tokensEntrada: number, tokensSaida: number, tokensCache: number,
 *   usageAusente: boolean,
 * }} RespostaDaIA
 * @typedef {{ texto: string, duracaoSegundos: number | null }} TranscricaoDaIA
 */

export class ErroDaIA extends Error {
  /**
   * @param {string} codigo
   * @param {boolean} transitorio
   * @param {unknown} [cause]
   */
  constructor(codigo, transitorio, cause) {
    super(`IA: ${codigo}`, { cause });
    this.name = 'ErroDaIA';
    this.codigo = codigo;
    this.transitorio = transitorio;
  }
}

/** @param {number} status */
const statusTransitorio = (status) =>
  status === HTTP_STATUS.TOO_MANY_REQUESTS || status >= HTTP_STATUS.INTERNAL_SERVER_ERROR;

/** Inteiro não negativo; qualquer outra coisa (ausente, texto, negativo) vira 0. @param {unknown} valor */
const contagem = (valor) =>
  typeof valor === 'number' && Number.isInteger(valor) && valor > 0 ? valor : 0;

/**
 * Uma chamada de conversa ao provedor.
 *
 * @param {{
 *   baseUrl: string, apiKey: string, modelo: string, mensagens: MensagemDaIA[],
 *   maxTokens?: number, timeoutMs?: number,
 * }} pedido
 * @returns {Promise<RespostaDaIA>}
 */
export async function chamarIA({
  baseUrl,
  apiKey,
  modelo,
  mensagens,
  maxTokens,
  timeoutMs = IA_PROVEDOR.TIMEOUT_MS,
}) {
  const corpo = {
    model: modelo,
    messages: mensagens,
    ...(maxTokens ? { max_tokens: maxTokens } : {}),
  };

  let resposta;

  try {
    // `globalThis` na hora da chamada: o teste troca por um falso.
    resposta = await globalThis.fetch(`${baseUrl.replace(/\/+$/, '')}${IA_PROVEDOR.CAMINHO}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(corpo),
      signal: globalThis.AbortSignal.timeout(timeoutMs),
    });
  } catch (erro) {
    throw new ErroDaIA(/** @type {Error} */ (erro)?.name ?? 'rede', true, erro);
  }

  if (!resposta.ok) {
    throw new ErroDaIA(`http_${resposta.status}`, statusTransitorio(resposta.status));
  }

  let json;

  try {
    json = await resposta.json();
  } catch (erro) {
    throw new ErroDaIA('json_invalido', true, erro);
  }

  const texto = json?.choices?.[0]?.message?.content;

  if (typeof texto !== 'string') {
    throw new ErroDaIA('resposta_sem_texto', true);
  }

  const usage = json?.usage;

  return {
    texto,
    tokensEntrada: contagem(usage?.prompt_tokens),
    tokensSaida: contagem(usage?.completion_tokens),
    tokensCache: contagem(usage?.prompt_tokens_details?.cached_tokens),
    usageAusente: !usage || typeof usage !== 'object',
  };
}

/**
 * Transcreve um áudio (`POST /audio/transcriptions`, multipart,
 * `response_format=verbose_json`). A duração (`duration`, em segundos) vem da
 * resposta; sem ela, `duracaoSegundos` é `null` e quem chama decide. O áudio e
 * o texto nunca são logados.
 *
 * @param {{
 *   baseUrl: string, apiKey: string, modelo: string,
 *   audio: { buffer: Uint8Array, mime: string, nome: string },
 *   idioma?: string, timeoutMs?: number,
 * }} pedido
 * @returns {Promise<TranscricaoDaIA>}
 */
export async function transcreverAudio({
  baseUrl,
  apiKey,
  modelo,
  audio,
  idioma,
  timeoutMs = IA_PROVEDOR.TIMEOUT_MS,
}) {
  const formulario = new globalThis.FormData();

  formulario.append('model', modelo);
  formulario.append('response_format', 'verbose_json');

  if (idioma) {
    formulario.append('language', idioma);
  }

  formulario.append('file', new globalThis.Blob([audio.buffer], { type: audio.mime }), audio.nome);

  let resposta;

  try {
    resposta = await globalThis.fetch(
      `${baseUrl.replace(/\/+$/, '')}${IA_PROVEDOR.CAMINHO_TRANSCRICAO}`,
      {
        method: 'POST',
        headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
        body: formulario,
        signal: globalThis.AbortSignal.timeout(timeoutMs),
      },
    );
  } catch (erro) {
    throw new ErroDaIA(/** @type {Error} */ (erro)?.name ?? 'rede', true, erro);
  }

  if (!resposta.ok) {
    throw new ErroDaIA(`http_${resposta.status}`, statusTransitorio(resposta.status));
  }

  let json;

  try {
    json = await resposta.json();
  } catch (erro) {
    throw new ErroDaIA('json_invalido', true, erro);
  }

  if (typeof json?.text !== 'string') {
    throw new ErroDaIA('resposta_sem_texto', true);
  }

  const { duration } = json;

  return {
    texto: json.text,
    duracaoSegundos: typeof duration === 'number' && Number.isFinite(duration) ? duration : null,
  };
}

/**
 * Embeddings de uma lista de textos (`POST /embeddings`, `encoding_format=float`), na ordem
 * pedida (a resposta traz `index`). Os textos nunca são logados. Resposta sem a lista completa
 * ou com vetor inválido é `ErroDaIA` definitivo.
 *
 * @param {{
 *   baseUrl: string, apiKey: string, modelo: string, textos: string[], timeoutMs?: number,
 * }} pedido
 * @returns {Promise<{ vetores: number[][], tokens: number, usageAusente: boolean }>}
 */
export async function gerarEmbeddings({
  baseUrl,
  apiKey,
  modelo,
  textos,
  timeoutMs = IA_PROVEDOR.TIMEOUT_MS,
}) {
  let resposta;

  try {
    resposta = await globalThis.fetch(
      `${baseUrl.replace(/\/+$/, '')}${IA_PROVEDOR.CAMINHO_EMBEDDINGS}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model: modelo, input: textos, encoding_format: 'float' }),
        signal: globalThis.AbortSignal.timeout(timeoutMs),
      },
    );
  } catch (erro) {
    throw new ErroDaIA(/** @type {Error} */ (erro)?.name ?? 'rede', true, erro);
  }

  if (!resposta.ok) {
    throw new ErroDaIA(`http_${resposta.status}`, statusTransitorio(resposta.status));
  }

  let json;

  try {
    json = await resposta.json();
  } catch (erro) {
    throw new ErroDaIA('json_invalido', true, erro);
  }

  const itens = Array.isArray(json?.data) ? json.data : [];
  /** @type {(number[] | undefined)[]} */
  const vetores = Array.from({ length: textos.length }, () => undefined);

  for (const item of itens) {
    if (Number.isInteger(item?.index) && Array.isArray(item?.embedding)) {
      vetores[item.index] = item.embedding;
    }
  }

  if (itens.length !== textos.length || vetores.some((vetor) => !vetor)) {
    throw new ErroDaIA('resposta_sem_embeddings', false);
  }

  const usage = json?.usage;

  return {
    vetores: /** @type {number[][]} */ (vetores),
    tokens: contagem(usage?.prompt_tokens ?? usage?.total_tokens),
    usageAusente: !usage || typeof usage !== 'object',
  };
}
