import { Buffer } from 'node:buffer';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp, LIMITE_WEBHOOKS } from '#api/app.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { assinar, carregarFixture } from '../__fixtures__/index.js';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

const filas = vi.hoisted(() => ({
  enfileirarEntradas: vi.fn(),
  enfileirarMidia: vi.fn(),
  encerrarFilas: vi.fn(),
}));

vi.mock('../adapters/filas.repository.js', () => filas);

const SEGREDO = 'segredo-do-app-de-teste';
const VERIFY_TOKEN = 'token-de-verificacao-de-teste';
const ROTA = '/webhooks/atendimento/whatsapp';
const PAYLOAD_TOO_LARGE = 413;
const UNSUPPORTED_MEDIA_TYPE = 415;
const BASE = {
  NODE_ENV: 'test',
  JWT_SECRET: 'access-secret-with-at-least-32-characters',
  JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
};

/** @param {Record<string, string>} [extra] */
const criarApp = (extra = {}) =>
  buildApp({ config: loadEnv({ ...BASE, ...extra }), logger: false });

let app;

beforeAll(async () => {
  app = await criarApp({ WHATSAPP_APP_SECRET: SEGREDO, WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN });
});

afterAll(() => app.close());

beforeEach(() => {
  vi.clearAllMocks();
  filas.enfileirarEntradas.mockResolvedValue(undefined);
});

/**
 * @param {Buffer | string} corpo
 * @param {Record<string, string>} [cabecalhos]
 */
const postar = (corpo, cabecalhos = {}) =>
  app.inject({
    method: 'POST',
    url: ROTA,
    headers: { 'content-type': 'application/json', ...cabecalhos },
    payload: corpo,
  });

describe('POST /webhooks/atendimento/whatsapp', () => {
  it('assinatura válida: enfileira um job por value e responde 200', async () => {
    const { corpo, json } = carregarFixture('texto');
    const resposta = await postar(corpo, { 'x-hub-signature-256': assinar(corpo, SEGREDO) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ enfileirados: 1 });
    expect(filas.enfileirarEntradas).toHaveBeenCalledWith([json.entry[0].changes[0].value]);
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(resposta.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(resposta.headers['x-ratelimit-limit']).toBe(String(LIMITE_WEBHOOKS.POR_IP));
  });

  it('a assinatura é sobre os bytes exatos: o mesmo JSON reformatado não passa', async () => {
    const { corpo, json } = carregarFixture('texto');
    const outroCorpo = JSON.stringify(json);
    const resposta = await postar(outroCorpo, { 'x-hub-signature-256': assinar(corpo, SEGREDO) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(filas.enfileirarEntradas).not.toHaveBeenCalled();
  });

  it.each([
    ['ausente', {}],
    ['com outro segredo', { 'x-hub-signature-256': assinar('{}', 'outro-segredo') }],
    ['sem o prefixo sha256=', { 'x-hub-signature-256': 'abc' }],
    ['com tamanho diferente', { 'x-hub-signature-256': 'sha256=abcd' }],
  ])('assinatura %s: 401 e nada enfileirado', async (_caso, cabecalhos) => {
    const { corpo } = carregarFixture('texto');
    const resposta = await postar(corpo, cabecalhos);

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(resposta.json().error.code).toBe('WEBHOOK_SIGNATURE_INVALID');
    expect(filas.enfileirarEntradas).not.toHaveBeenCalled();
  });

  it('corpo acima de 1 MB: 413, nada enfileirado', async () => {
    const corpo = Buffer.alloc(LIMITE_WEBHOOKS.CORPO_BYTES + 1, 'a');
    const resposta = await postar(corpo, { 'x-hub-signature-256': assinar(corpo, SEGREDO) });

    expect(resposta.statusCode).toBe(PAYLOAD_TOO_LARGE);
    expect(filas.enfileirarEntradas).not.toHaveBeenCalled();
  });

  it('JSON inválido com assinatura válida: 400', async () => {
    const corpo = '{"object":';
    const resposta = await postar(corpo, { 'x-hub-signature-256': assinar(corpo, SEGREDO) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe('INVALID_JSON');
    expect(filas.enfileirarEntradas).not.toHaveBeenCalled();
  });

  it('outro object: 200 e ignora', async () => {
    const corpo = JSON.stringify({ object: 'page', entry: [] });
    const resposta = await postar(corpo, { 'x-hub-signature-256': assinar(corpo, SEGREDO) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ enfileirados: 0 });
    expect(filas.enfileirarEntradas).not.toHaveBeenCalled();
  });

  it('fila fora do ar: 503 (a Meta reenvia)', async () => {
    filas.enfileirarEntradas.mockRejectedValue(new Error('Redis fora'));

    const { corpo } = carregarFixture('status-read');
    const resposta = await postar(corpo, { 'x-hub-signature-256': assinar(corpo, SEGREDO) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
    expect(resposta.json().error.code).toBe('QUEUE_UNAVAILABLE');
  });

  it('outro tipo de corpo: 415', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: ROTA,
      headers: { 'content-type': 'text/plain' },
      payload: 'oi',
    });

    expect(resposta.statusCode).toBe(UNSUPPORTED_MEDIA_TYPE);
  });
});

describe('GET /webhooks/atendimento/whatsapp (verificação da Meta)', () => {
  /** @param {string} token */
  const verificar = (token, modo = 'subscribe') =>
    app.inject({
      method: 'GET',
      url: ROTA,
      query: { 'hub.mode': modo, 'hub.verify_token': token, 'hub.challenge': '1158201444' },
    });

  it('token certo: 200 text/plain com o hub.challenge', async () => {
    const resposta = await verificar(VERIFY_TOKEN);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.headers['content-type']).toMatch(/^text\/plain/);
    expect(resposta.body).toBe('1158201444');
  });

  it('token errado ou modo errado: 403', async () => {
    expect((await verificar('errado')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect((await verificar(VERIFY_TOKEN, 'unsubscribe')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    const semQuery = await app.inject({ method: 'GET', url: ROTA });

    expect(semQuery.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });
});

describe('webhook sem segredos no ambiente', () => {
  let semSegredos;

  beforeAll(async () => {
    semSegredos = await criarApp();
  });

  afterAll(() => semSegredos.close());

  it('POST sem WHATSAPP_APP_SECRET: 503, nada enfileirado', async () => {
    const { corpo } = carregarFixture('texto');
    const resposta = await semSegredos.inject({
      method: 'POST',
      url: ROTA,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': assinar(corpo, '') },
      payload: corpo,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
    expect(filas.enfileirarEntradas).not.toHaveBeenCalled();
  });

  it('GET sem WHATSAPP_VERIFY_TOKEN: 403 mesmo com token vazio', async () => {
    const resposta = await semSegredos.inject({
      method: 'GET',
      url: ROTA,
      query: { 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '1' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });
});

describe('o parser cru fica só em /webhooks', () => {
  it('o resto da API continua lendo JSON (JSON quebrado: 400 INVALID_JSON)', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{"email":',
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe('INVALID_JSON');
  });

  it('fora de /webhooks não há o limite de webhooks nem o no-store', async () => {
    const resposta = await app.inject({ method: 'GET', url: '/health' });

    expect(resposta.headers['x-robots-tag']).toBeUndefined();
    expect(resposta.headers['x-ratelimit-limit']).toBeUndefined();
  });
});
