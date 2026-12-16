import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { obterMetricasDoAtendimento } from '../services/metricas.service.js';

/** Rotas dos números do atendimento: login, módulo, flag, papel e validação na borda HTTP. */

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

vi.mock('../../adapters/filas.repository.js', () => ({
  enfileirarEntradas: vi.fn(),
  enfileirarMidia: vi.fn(),
  encerrarFilas: vi.fn(),
}));

vi.mock('../services/metricas.service.js', () => ({ obterMetricasDoAtendimento: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const URL = '/atendimento/metricas';

let app;
let tokenDono;
let tokenMaster;
let tokenOperador;

/** @param {string} token */
const autorizado = (token) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  app = await buildApp({
    config: loadEnv({
      NODE_ENV: 'test',
      JWT_SECRET: 'access-secret-with-at-least-32-characters',
      JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    }),
    logger: false,
  });

  tokenDono = signAccessToken(app, { tenantId: TENANT, userId: 'u-dono', role: 'DONO' });
  tokenMaster = signAccessToken(app, { tenantId: TENANT, userId: 'u-master', role: 'MASTER' });
  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-op', role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyModulos.mockResolvedValue([{ moduleKey: 'atendimento' }]);
  findManyFeatures.mockResolvedValue([{ featureKey: 'atendimento.inbox' }]);
  obterMetricasDoAtendimento.mockResolvedValue({ resumo: { conversas: 0 } });
});

describe(`GET ${URL}`, () => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it('OPERADOR → 403, mesmo com a flag', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: URL,
      headers: autorizado(tokenOperador),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(obterMetricasDoAtendimento).not.toHaveBeenCalled();
  });

  it('sem a flag do inbox → 403', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await app.inject({ method: 'GET', url: URL, headers: autorizado(tokenDono) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('sem o módulo contratado → 403', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await app.inject({ method: 'GET', url: URL, headers: autorizado(tokenDono) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('DONO e MASTER leem, sem cache, passando só o tenant do token e a consulta validada', async () => {
    for (const token of [tokenDono, tokenMaster]) {
      const resposta = await app.inject({
        method: 'GET',
        url: `${URL}?de=2026-05-01&ate=2026-05-31&canalId=${CANAL}`,
        headers: autorizado(token),
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
      expect(resposta.headers['cache-control']).toBe('no-store');
    }

    expect(obterMetricasDoAtendimento).toHaveBeenCalledWith(TENANT, {
      de: '2026-05-01',
      ate: '2026-05-31',
      canalId: CANAL,
    });
  });

  it('sem datas usa o padrão', async () => {
    const resposta = await app.inject({ method: 'GET', url: URL, headers: autorizado(tokenDono) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(obterMetricasDoAtendimento).toHaveBeenCalledWith(TENANT, {});
  });

  it.each([
    '?de=2026-05-01',
    '?de=2026-05-10&ate=2026-05-01',
    '?de=2025-01-01&ate=2026-12-31',
    '?de=ontem&ate=hoje',
    '?de=2026-05-01&ate=2026-05-02&canalId=nao-e-uuid',
  ])('consulta inválida %s → 400', async (consulta) => {
    const resposta = await app.inject({
      method: 'GET',
      url: `${URL}${consulta}`,
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(obterMetricasDoAtendimento).not.toHaveBeenCalled();
  });
});
