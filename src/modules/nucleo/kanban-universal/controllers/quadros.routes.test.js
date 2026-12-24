/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { registrarModulos } from '#core/registry/modules.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  BOARD_TYPE_FALSO,
  COLUNA_ABERTA,
  criarModuloFalso,
  QUADRO_FALSO,
} from '../testing/provedor-falso.js';

/**
 * Rotas de quadro de entidade (colunas, resumo, cards por ids e ações) na aplicação inteira:
 * módulo e flag desligados, validação na borda e resposta do provedor falso.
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
const URL = `/kanban/quadros/${BOARD_TYPE_FALSO}/${QUADRO_FALSO}`;

// [método, url, corpo]
const ROTAS = [
  ['GET', `${URL}/colunas`],
  ['POST', `${URL}/resumo`, { colunaRef: COLUNA_ABERTA }],
  ['POST', `${URL}/cards/por-ids`, { ids: ['a', 'sumiu'] }],
  ['GET', `${URL}/cards/a/acoes`],
];

let app;
let tokenOperador;

const pedir = (method, url, payload) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${tokenOperador}` } });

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

  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-op', role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyFeatures.mockResolvedValue([{ featureKey: 'kanban_universal.quadros_entidade' }]);

  findManyModulos.mockResolvedValue([
    { moduleKey: 'kanban_universal' },
    { moduleKey: 'provedor_falso' },
  ]);

  const falso = criarModuloFalso([{ id: 'a', coluna: COLUNA_ABERTA, valor: 10 }]);

  // O provedor falso não relê por id: sem isto a rota de `por-ids` responde 404.
  falso.quadros[0].buscarCards = async () => [{ entidadeId: 'a', atualizadoEm: null }];
  registrarModulos([falso]);
});

describe.each(ROTAS)('%s %s', (method, url, payload) => {
  it('sem a flag quadros_entidade → 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
  });

  it('módulo Kanban desligado → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([{ moduleKey: 'provedor_falso' }]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
  });

  it('módulo dono do quadro não contratado → 404', async () => {
    findManyModulos.mockResolvedValue([{ moduleKey: 'kanban_universal' }]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(resposta.json().error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
  });
});

describe('quadro de entidade: sucesso (OPERADOR)', () => {
  it('lista as colunas', async () => {
    const resposta = await pedir('GET', `${URL}/colunas`);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data.map((coluna) => coluna.ref)).toEqual(['aberta', 'perdida']);
  });

  it('resume a coluna', async () => {
    const resposta = await pedir('POST', `${URL}/resumo`, { colunaRef: COLUNA_ABERTA });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ total: 1, soma: 10 });
  });

  it('relê por ids e aponta os ausentes', async () => {
    const resposta = await pedir('POST', `${URL}/cards/por-ids`, { ids: ['a', 'sumiu'] });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data.itens.map((card) => card.entidadeId)).toEqual(['a']);
    expect(resposta.json().data.ausentes).toEqual(['sumiu']);
  });

  it('devolve as ações permitidas do card', async () => {
    const resposta = await pedir('GET', `${URL}/cards/a/acoes`);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(['mover']);
  });
});

describe('quadro de entidade: validação na borda', () => {
  const RUIM = `/kanban/quadros/Tipo-Invalido/${QUADRO_FALSO}`;

  it.each([
    ['GET', `${RUIM}/colunas`],
    ['GET', `${RUIM}/cards/a/acoes`],
    ['GET', `${URL}/cards/%20/acoes`],
    ['POST', `${URL}/resumo`, {}],
    ['POST', `${URL}/resumo`, { colunaRef: COLUNA_ABERTA, tenantId: TENANT }],
    ['POST', `${URL}/cards/por-ids`, { ids: [] }],
    ['POST', `${URL}/cards/por-ids`, { ids: Array.from({ length: 101 }, (_, i) => `${i}`) }],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
