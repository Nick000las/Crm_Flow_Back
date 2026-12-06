import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  enviarMensagemPelaGraph,
  ErroDaGraph,
  esperaDoRetryAfter,
  subirMidiaPelaGraph,
} from './graph-api.provider.js';

const GRAPH = 'https://graph.exemplo.test/v23.0';
const NUMERO = '200000000000001';
const TOKEN = 'EAAG-token-ficticio-do-provider';
const OK = 200;
const BAD_REQUEST = 400;
const TOO_MANY = 429;
const BAD_GATEWAY = 502;
const RETRY_SEGUNDOS = '30';
const RETRY_MS = 30_000;
const TAMANHO_DO_ARQUIVO = 3;
const DOIS_SEGUNDOS_MS = 2_000;
const CINCO_SEGUNDOS_MS = 5_000;
const CODIGO_META = 131047;
const SUBCODIGO_META = 2494010;
const { Response } = globalThis;
const fetchOriginal = globalThis.fetch;

/** @param {(url: string, init: RequestInit) => Promise<Response>} implementacao */
function trocarFetch(implementacao) {
  const falso = vi.fn(implementacao);

  globalThis.fetch = /** @type {any} */ (falso);

  return falso;
}

afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

describe('enviarMensagemPelaGraph', () => {
  it('faz POST JSON em /{phone_number_id}/messages com o token só no cabeçalho', async () => {
    const fetch = trocarFetch(async () =>
      Response.json({ messages: [{ id: 'wamid.1' }] }, { status: OK }),
    );

    const corpo = await enviarMensagemPelaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
      corpo: { messaging_product: 'whatsapp', to: '5511900000000' },
    });

    expect(corpo).toEqual({ messages: [{ id: 'wamid.1' }] });

    const [url, init] = fetch.mock.calls[0];

    expect(url).toBe(`${GRAPH}/${NUMERO}/messages`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');

    expect(init.headers).toMatchObject({
      authorization: `Bearer ${TOKEN}`,
      'content-type': 'application/json',
    });

    expect(String(init.body)).not.toContain(TOKEN);
  });

  it('lê error.code e error_subcode do corpo da Meta, sem guardar a mensagem', async () => {
    trocarFetch(async () =>
      Response.json(
        {
          error: {
            message: '(#131047) Re-engagement message para 5511900000000',
            code: CODIGO_META,
            error_subcode: SUBCODIGO_META,
          },
        },
        { status: BAD_REQUEST },
      ),
    );

    const erro = await enviarMensagemPelaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
      corpo: {},
    }).catch((e) => e);

    expect(erro).toBeInstanceOf(ErroDaGraph);
    expect(erro.codigo).toBe('http_400');
    expect(erro.transitorio).toBe(false);

    expect(erro.detalhes).toMatchObject({
      status: BAD_REQUEST,
      codigoMeta: CODIGO_META,
      subcodigoMeta: SUBCODIGO_META,
    });

    expect(erro.message).not.toContain('5511900000000');
    expect(JSON.stringify(erro.detalhes)).not.toContain('Re-engagement');
  });

  it('traz o Retry-After do 429 em ms', async () => {
    trocarFetch(
      async () =>
        new Response('{}', { status: TOO_MANY, headers: { 'retry-after': RETRY_SEGUNDOS } }),
    );

    const erro = await enviarMensagemPelaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
      corpo: {},
    }).catch((e) => e);

    expect(erro.transitorio).toBe(true);
    expect(erro.detalhes).toMatchObject({ status: TOO_MANY, tentarAposMs: RETRY_MS });
  });

  it('erro sem corpo JSON fica só com o status', async () => {
    trocarFetch(async () => new Response('<html>', { status: BAD_GATEWAY }));

    const erro = await enviarMensagemPelaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
      corpo: {},
    }).catch((e) => e);

    expect(erro.detalhes).toEqual({ status: BAD_GATEWAY });
  });

  it('conexão recusada marca antesDoEnvio; timeout não', async () => {
    trocarFetch(async () => {
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    });

    const recusada = await enviarMensagemPelaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
      corpo: {},
    }).catch((e) => e);

    expect(recusada.codigo).toBe('ECONNREFUSED');
    expect(recusada.detalhes).toEqual({ antesDoEnvio: true });

    trocarFetch(async () => {
      throw new globalThis.DOMException('timeout', 'TimeoutError');
    });

    const timeout = await enviarMensagemPelaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
      corpo: {},
    }).catch((e) => e);

    expect(timeout.codigo).toBe('TimeoutError');
    expect(timeout.detalhes).toEqual({ antesDoEnvio: false });
  });

  it('2xx com corpo ilegível lança com corpoIlegivel', async () => {
    trocarFetch(async () => new Response('não é json', { status: OK }));

    const erro = await enviarMensagemPelaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
      corpo: {},
    }).catch((e) => e);

    expect(erro.codigo).toBe('json_invalido');
    expect(erro.detalhes).toMatchObject({ status: OK, corpoIlegivel: true });
  });
});

describe('subirMidiaPelaGraph', () => {
  it('faz upload multipart em /{phone_number_id}/media e devolve o id', async () => {
    const fetch = trocarFetch(async () => Response.json({ id: 'midia-1' }, { status: OK }));

    const resultado = await subirMidiaPelaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
      mime: 'image/jpeg',
      nome: 'arquivo',
      conteudo: new Uint8Array(TAMANHO_DO_ARQUIVO),
    });

    expect(resultado).toEqual({ id: 'midia-1' });

    const [url, init] = fetch.mock.calls[0];

    expect(url).toBe(`${GRAPH}/${NUMERO}/media`);
    expect(init.body).toBeInstanceOf(globalThis.FormData);
    expect(init.body.get('messaging_product')).toBe('whatsapp');
    expect(init.body.get('type')).toBe('image/jpeg');
    expect(init.headers).not.toHaveProperty('content-type');
  });

  it('resposta sem id lança', async () => {
    trocarFetch(async () => Response.json({}, { status: OK }));

    const erro = await subirMidiaPelaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
      mime: 'image/jpeg',
      nome: 'arquivo',
      conteudo: new Uint8Array([1]),
    }).catch((e) => e);

    expect(erro).toBeInstanceOf(ErroDaGraph);
    expect(erro.codigo).toBe('sem_id_da_midia');
  });
});

describe('esperaDoRetryAfter', () => {
  it('aceita segundos, data HTTP e ignora o resto', () => {
    const agora = Date.parse('2026-12-06T12:00:00Z');

    expect(esperaDoRetryAfter('2', agora)).toBe(DOIS_SEGUNDOS_MS);
    expect(esperaDoRetryAfter('Sun, 06 Dec 2026 12:00:05 GMT', agora)).toBe(CINCO_SEGUNDOS_MS);
    expect(esperaDoRetryAfter('qualquer', agora)).toBeUndefined();
    expect(esperaDoRetryAfter(null, agora)).toBeUndefined();
  });
});
