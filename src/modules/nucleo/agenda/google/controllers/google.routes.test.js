/* eslint-disable no-magic-numbers -- códigos HTTP e tamanhos literais nos casos */
import { randomBytes } from 'node:crypto';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

/**
 * Rotas do Google Calendar da agenda (S2-B04) sem banco: desligado sem credenciais (estado que
 * ensina, 503 no conectar), papel (o BOT não conecta), flag, e o callback público que devolve o
 * navegador ao front com o motivo, sem repetir o `code` na URL de volta.
 */

const findManyModulos = vi.fn();
const findManyFeatures = vi.fn();

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(() => ({
    tenantModule: { findMany: findManyModulos },
    tenantModuleFeature: { findMany: findManyFeatures },
  })),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const VARIAVEIS = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URI',
  'GOOGLE_TOKEN_KEY',
  'FRONTEND_URL',
];
const salvo = {};
let app;

const comPapel = (role) => ({
  authorization: `Bearer ${signAccessToken(app, { tenantId: TENANT, userId: '00000000-0000-0000-0000-0000000000a1', role })}`,
});

function configurar() {
  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: 'cliente.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'segredo',
    GOOGLE_REDIRECT_URI: 'https://api.exemplo.com/public/agenda/google/callback',
    GOOGLE_TOKEN_KEY: randomBytes(32).toString('base64'),
  });
}

beforeAll(async () => {
  for (const nome of VARIAVEIS) {
    salvo[nome] = process.env[nome];
    delete process.env[nome];
  }

  app = await buildApp({
    config: loadEnv({
      NODE_ENV: 'test',
      CORS_ORIGIN: 'http://localhost:5173',
      JWT_SECRET: 'access-secret-with-at-least-32-characters',
      JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    }),
    logger: false,
  });
});

afterAll(async () => {
  await app.close();

  for (const nome of VARIAVEIS) {
    if (salvo[nome] === undefined) {
      delete process.env[nome];
    } else {
      process.env[nome] = salvo[nome];
    }
  }
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyFeatures.mockResolvedValue([{ featureKey: 'agenda.base' }]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'agenda' }]);
  process.env.FRONTEND_URL = 'https://app.exemplo.com';
});

afterEach(() => {
  for (const nome of VARIAVEIS) {
    delete process.env[nome];
  }
});

describe('rotas do Google Calendar (S2-B04)', () => {
  it('sem credenciais: estado "não configurado" e conectar 503 que ensina', async () => {
    const estado = await app.inject({
      method: 'GET',
      url: '/agenda/google/estado',
      headers: comPapel('OPERADOR'),
    });

    expect(estado.statusCode).toBe(HTTP_STATUS.OK);

    expect(estado.json().data).toEqual({
      configurado: false,
      mensagem: 'Integração não configurada neste ambiente',
      conexao: null,
      vinculos: [],
    });

    const conectar = await app.inject({
      method: 'POST',
      url: '/agenda/google/conectar',
      headers: comPapel('DONO'),
    });

    expect(conectar.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
    expect(conectar.json().error.details).toEqual({ motivo: 'nao_configurado' });
  });

  it('o BOT não conecta; sem a flag, 403', async () => {
    const bot = await app.inject({
      method: 'GET',
      url: '/agenda/google/estado',
      headers: comPapel('BOT'),
    });

    // O token de BOT nem passa pelo login humano (401) ou cai no papel (403): nunca 200.
    expect([HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.FORBIDDEN]).toContain(bot.statusCode);

    findManyFeatures.mockResolvedValue([]);

    const semFlag = await app.inject({
      method: 'GET',
      url: '/agenda/google/estado',
      headers: comPapel('DONO'),
    });

    expect(semFlag.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('configurado: conectar devolve a URL do Google com state e PKCE', async () => {
    configurar();

    const resposta = await app.inject({
      method: 'POST',
      url: '/agenda/google/conectar',
      headers: comPapel('OPERADOR'),
    });
    const url = new URL(resposta.json().data.url);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(url.hostname).toBe('accounts.google.com');
    expect(url.searchParams.get('state')).toBeTruthy();
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('access_type')).toBe('offline');
  });

  it('callback público: state inválido volta ao front com o motivo, sem o code', async () => {
    configurar();

    const resposta = await app.inject({
      method: 'GET',
      url: '/public/agenda/google/callback?code=codigo-secreto&state=forjado.forjado',
    });

    expect(resposta.statusCode).toBe(302);

    expect(resposta.headers.location).toBe(
      'https://app.exemplo.com/configuracoes?google=erro&motivo=estado_invalido',
    );

    expect(resposta.headers.location).not.toContain('codigo-secreto');
  });

  it('callback sem credenciais: motivo nao_configurado', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/public/agenda/google/callback?code=x&state=y',
    });

    expect(resposta.headers.location).toContain('motivo=nao_configurado');
  });
});
