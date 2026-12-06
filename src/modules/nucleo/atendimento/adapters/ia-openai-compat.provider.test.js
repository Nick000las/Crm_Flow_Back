import { afterEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { IA_PROVEDOR } from '../constants.js';
import { chamarIA, ErroDaIA, transcreverAudio } from './ia-openai-compat.provider.js';

const BASE = 'https://ia.teste.invalid/v1';
const CHAVE = 'chave-secreta-de-teste';
const PEDIDO = {
  baseUrl: BASE,
  apiKey: CHAVE,
  modelo: 'gpt-4o-mini',
  mensagens: [{ role: 'user', content: 'texto-do-cliente-que-nao-pode-vazar' }],
};
const ENTRADA = 120;
const SAIDA = 30;
const CACHE = 100;
const MAX_TOKENS = 256;
const TIMEOUT_CURTO_MS = 5;
const BAD_GATEWAY = 502;

const { Response } = globalThis;

/** @param {unknown} corpo @param {number} [status] */
const resposta = (corpo, status = HTTP_STATUS.OK) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const COMPLETA = {
  choices: [{ message: { content: 'olá!' } }],
  usage: {
    prompt_tokens: ENTRADA,
    completion_tokens: SAIDA,
    prompt_tokens_details: { cached_tokens: CACHE },
  },
};

/** @param {Promise<unknown>} promessa */
const falhaDe = (promessa) =>
  promessa.then(
    () => {
      throw new Error('esperava falha');
    },
    (erro) => erro,
  );

afterEach(() => vi.unstubAllGlobals());

describe('chamarIA (provedor compatível com a OpenAI)', () => {
  it('chama /chat/completions com a chave no cabeçalho e lê o texto e os tokens', async () => {
    const falso = vi.fn(async () => resposta(COMPLETA));

    vi.stubGlobal('fetch', falso);

    const resultado = await chamarIA({ ...PEDIDO, maxTokens: MAX_TOKENS });

    expect(resultado).toEqual({
      texto: 'olá!',
      tokensEntrada: ENTRADA,
      tokensSaida: SAIDA,
      tokensCache: CACHE,
      usageAusente: false,
    });

    const [url, opcoes] = falso.mock.calls[0];

    expect(url).toBe(`${BASE}${IA_PROVEDOR.CAMINHO}`);
    expect(opcoes.method).toBe('POST');
    expect(opcoes.headers.authorization).toBe(`Bearer ${CHAVE}`);
    expect(opcoes.signal).toBeInstanceOf(globalThis.AbortSignal);

    expect(JSON.parse(opcoes.body)).toEqual({
      model: 'gpt-4o-mini',
      messages: PEDIDO.mensagens,
      max_tokens: MAX_TOKENS,
    });
  });

  it('base com barra no fim não duplica a barra', async () => {
    const falso = vi.fn(async () => resposta(COMPLETA));

    vi.stubGlobal('fetch', falso);
    await chamarIA({ ...PEDIDO, baseUrl: `${BASE}/` });
    expect(falso.mock.calls[0][0]).toBe(`${BASE}${IA_PROVEDOR.CAMINHO}`);
  });

  it('sem cached_tokens, o cache é 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        resposta({
          ...COMPLETA,
          usage: { prompt_tokens: ENTRADA, completion_tokens: SAIDA },
        }),
      ),
    );

    expect(await chamarIA(PEDIDO)).toMatchObject({ tokensCache: 0, usageAusente: false });
  });

  it('200 sem usage: tokens 0 e usageAusente', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => resposta({ choices: [{ message: { content: 'oi' } }] })),
    );

    expect(await chamarIA(PEDIDO)).toEqual({
      texto: 'oi',
      tokensEntrada: 0,
      tokensSaida: 0,
      tokensCache: 0,
      usageAusente: true,
    });
  });

  it.each([
    HTTP_STATUS.TOO_MANY_REQUESTS,
    HTTP_STATUS.INTERNAL_SERVER_ERROR,
    BAD_GATEWAY,
    HTTP_STATUS.SERVICE_UNAVAILABLE,
  ])('%s é transitório (vale tentar de novo)', async (status) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => resposta({ error: 'x' }, status)),
    );

    const erro = await falhaDe(chamarIA(PEDIDO));

    expect(erro).toBeInstanceOf(ErroDaIA);
    expect(erro).toMatchObject({ codigo: `http_${status}`, transitorio: true });
  });

  it.each([HTTP_STATUS.BAD_REQUEST, HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.NOT_FOUND])(
    '%s é definitivo',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => resposta({ error: 'x' }, status)),
      );

      const erro = await falhaDe(chamarIA(PEDIDO));

      expect(erro).toMatchObject({ codigo: `http_${status}`, transitorio: false });
    },
  );

  it('erro de rede é transitório', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );

    expect(await falhaDe(chamarIA(PEDIDO))).toMatchObject({
      codigo: 'TypeError',
      transitorio: true,
    });
  });

  it('timeout é transitório (o fetch de verdade aborta pelo sinal)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url, { signal }) =>
          new Promise((_resolve, rejeitar) => {
            signal.addEventListener('abort', () => rejeitar(signal.reason));
          }),
      ),
    );

    const erro = await falhaDe(chamarIA({ ...PEDIDO, timeoutMs: TIMEOUT_CURTO_MS }));

    expect(erro).toMatchObject({ codigo: 'TimeoutError', transitorio: true });
  });

  it('JSON inválido e resposta sem texto são transitórios', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('não é json', { status: HTTP_STATUS.OK })),
    );

    expect(await falhaDe(chamarIA(PEDIDO))).toMatchObject({ codigo: 'json_invalido' });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => resposta({ choices: [] })),
    );

    expect(await falhaDe(chamarIA(PEDIDO))).toMatchObject({
      codigo: 'resposta_sem_texto',
      transitorio: true,
    });
  });

  it('o erro nunca carrega a chave nem o texto enviado', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => resposta({ error: { message: 'eco' } }, HTTP_STATUS.BAD_REQUEST)),
    );

    const erro = await falhaDe(chamarIA(PEDIDO));

    expect(`${erro.message} ${erro.codigo} ${erro.stack}`).not.toContain(CHAVE);
    expect(`${erro.message} ${erro.codigo}`).not.toContain('texto-do-cliente');
  });
});

describe('transcreverAudio (/audio/transcriptions)', () => {
  const DURACAO = 12.5;
  const BYTES_DO_AUDIO = new globalThis.TextEncoder().encode('audio');
  const AUDIO = { buffer: new Uint8Array(BYTES_DO_AUDIO), mime: 'audio/ogg', nome: 'audio.ogg' };
  const PEDIDO_DE_AUDIO = { baseUrl: BASE, apiKey: CHAVE, modelo: 'whisper-1', audio: AUDIO };

  it('envia multipart com a chave e o verbose_json; lê o texto e a duração', async () => {
    const falso = vi.fn(async () => resposta({ text: 'olá', duration: DURACAO }));

    vi.stubGlobal('fetch', falso);

    const resultado = await transcreverAudio({ ...PEDIDO_DE_AUDIO, idioma: 'pt' });

    expect(resultado).toEqual({ texto: 'olá', duracaoSegundos: DURACAO });

    const [url, opcoes] = falso.mock.calls[0];

    expect(url).toBe(`${BASE}${IA_PROVEDOR.CAMINHO_TRANSCRICAO}`);
    expect(opcoes.method).toBe('POST');
    expect(opcoes.headers.authorization).toBe(`Bearer ${CHAVE}`);
    expect(opcoes.body).toBeInstanceOf(globalThis.FormData);
    expect(opcoes.body.get('model')).toBe('whisper-1');
    expect(opcoes.body.get('response_format')).toBe('verbose_json');
    expect(opcoes.body.get('language')).toBe('pt');
    expect(opcoes.body.get('file').name).toBe('audio.ogg');
  });

  it('resposta sem duração: duracaoSegundos null', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => resposta({ text: 'olá' })),
    );

    expect(await transcreverAudio(PEDIDO_DE_AUDIO)).toEqual({
      texto: 'olá',
      duracaoSegundos: null,
    });
  });

  it('429 e 5xx são transitórios; 4xx, não; sem texto, falha', async () => {
    for (const [status, transitorio] of [
      [HTTP_STATUS.TOO_MANY_REQUESTS, true],
      [BAD_GATEWAY, true],
      [HTTP_STATUS.BAD_REQUEST, false],
    ]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => resposta({}, status)),
      );

      expect(await falhaDe(transcreverAudio(PEDIDO_DE_AUDIO))).toMatchObject({
        codigo: `http_${status}`,
        transitorio,
      });
    }

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => resposta({ duration: 1 })),
    );

    expect(await falhaDe(transcreverAudio(PEDIDO_DE_AUDIO))).toMatchObject({
      codigo: 'resposta_sem_texto',
    });
  });
});
