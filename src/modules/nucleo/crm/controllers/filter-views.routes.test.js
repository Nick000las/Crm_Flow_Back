/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as views from '../services/filter-views.service.js';

/**
 * Rotas das views salvas: acesso, validação na borda e dono da view vindo do token. Qualquer
 * papel usa (a view é de quem salvou). Service mockado.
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

vi.mock('../services/filter-views.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarViews: vi.fn(),
  salvarView: vi.fn(),
  excluirView: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ID = '00000000-0000-0000-0000-0000000000a1';
const OUTRO = '00000000-0000-0000-0000-0000000000b1';

let app;
let tokenDono;
let tokenOperador;

const pedir = (method, url, payload, token = tokenDono) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

beforeAll(async () => {
  app = await buildApp({
    config: loadEnv({
      NODE_ENV: 'test',
      CORS_ORIGIN: 'http://localhost:5173',
      JWT_SECRET: 'access-secret-with-at-least-32-characters',
      JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    }),
    logger: false,
  });

  tokenDono = signAccessToken(app, { tenantId: TENANT, userId: 'u-dono', role: 'DONO' });
  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-op', role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyFeatures.mockResolvedValue([]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);

  for (const modulo of [views]) {
    for (const funcao of Object.values(modulo).filter((item) => vi.isMockFunction(item))) {
      funcao.mockReset();
      funcao.mockResolvedValue({ id: ID });
    }
  }
});

const ROTAS = [
  ['GET', '/crm/filter-views', undefined, () => views.listarViews],
  ['POST', '/crm/filter-views', { nome: 'A', filtros: {} }, () => views.salvarView],
  ['DELETE', `/crm/filter-views/${ID}`, undefined, () => views.excluirView],
];

describe.each(ROTAS)('%s %s: acesso', (method, url, payload, servico) => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method, url, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(servico()).not.toHaveBeenCalled();
  });

  it('sem o módulo CRM → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
    expect(servico()).not.toHaveBeenCalled();
  });
});

describe('views: sucesso, com o usuário do token', () => {
  it('lista, salva (201) e exclui', async () => {
    const lista = await pedir('GET', '/crm/filter-views', undefined, tokenOperador);
    const salva = await pedir(
      'POST',
      '/crm/filter-views',
      { nome: ' Quentes ', filtros: { busca: 'a' }, userId: OUTRO },
      tokenOperador,
    );
    const excluida = await pedir('DELETE', `/crm/filter-views/${ID}`, undefined, tokenOperador);

    expect([lista, salva, excluida].map((r) => r.statusCode)).toEqual([200, 201, 200]);
    expect(views.listarViews).toHaveBeenCalledWith(TENANT, 'u-op');

    expect(views.salvarView).toHaveBeenCalledWith(TENANT, 'u-op', {
      nome: 'Quentes',
      filtros: { busca: 'a', filtros: [] },
    });

    expect(views.excluirView).toHaveBeenCalledWith(TENANT, 'u-op', ID);
  });
});

describe('validação na borda', () => {
  it.each([
    ['POST', '/crm/filter-views', { filtros: {} }],
    ['POST', '/crm/filter-views', { nome: 'A' }],
    ['POST', '/crm/filter-views', { nome: 'A', filtros: { funilEstagioId: 'abc' } }],
    ['DELETE', '/crm/filter-views/abc'],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
