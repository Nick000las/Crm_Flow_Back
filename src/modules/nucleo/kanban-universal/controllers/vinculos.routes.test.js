import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { registrarModulos } from '#core/registry/modules.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as equipe from '../adapters/board-members.repository.js';
import * as queries from '../adapters/kanban.repository.js';
import { buscarCardsVinculados } from '../adapters/vinculos.repository.js';
import { executarComEvento } from '../services/native-kanban.service.js';
import { criarModuloFalso } from '../testing/provedor-falso.js';

/**
 * Rotas de vínculo de card com registro de outro módulo: módulo e flag desligados, papel,
 * validação na borda e o que chega ao service. Repositórios simulados.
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

vi.mock('../adapters/kanban.repository.js', async (importOriginal) =>
  Object.fromEntries(Object.keys(await importOriginal()).map((nome) => [nome, vi.fn()])),
);

vi.mock('../adapters/board-members.repository.js', () => ({
  buscarUsuariosAtivos: vi.fn(),
  gravarParticipantes: vi.fn(),
  listarParticipantes: vi.fn(),
}));

vi.mock('../adapters/vinculos.repository.js', async (importOriginal) =>
  Object.fromEntries(Object.keys(await importOriginal()).map((nome) => [nome, vi.fn()])),
);

vi.mock('../services/native-kanban.service.js', async (importOriginal) => {
  const real = await importOriginal();

  return {
    ...real,
    executar: vi.fn(real.executar),
    executarComEvento: vi.fn(real.executarComEvento),
  };
});

vi.mock('../services/realtime.service.js', () => ({
  autenticarConexao: vi.fn(),
  autorizarSala: vi.fn(),
  listarDestinatarios: vi.fn(async () => []),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const OPERADOR = '00000000-0000-0000-0000-0000000000e1';
const ID = '00000000-0000-0000-0000-0000000000a1';
const REGISTRO = '00000000-0000-0000-0000-0000000000c1';
const ENTIDADE = { entidadeTipo: 'falsa', entidadeId: REGISTRO };
const LISTA = `/kanban/vinculos?entidadeTipo=falsa&entidadeId=${REGISTRO}`;
const CARD = `/kanban/cards/${ID}/vinculo`;

// [método, url, corpo]
const ROTAS = [
  ['GET', LISTA],
  ['PUT', CARD, ENTIDADE],
  ['DELETE', CARD],
];
const ESCRITAS = ROTAS.slice(1);

let app;
let tokenDono;
let tokenOperador;

const pedir = (method, url, payload, token = tokenOperador) =>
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
  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: OPERADOR, role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyFeatures.mockResolvedValue([{ featureKey: 'kanban_universal.vinculo_entidade' }]);

  findManyModulos.mockResolvedValue([
    { moduleKey: 'kanban_universal' },
    { moduleKey: 'provedor_falso' },
  ]);

  for (const funcao of Object.values(queries)) {
    funcao.mockResolvedValue([]);
  }

  queries.withKanbanTransaction.mockImplementation((_tenantId, callback) => callback({}));
  queries.findResourceBoards.mockResolvedValue([{ board_id: ID }]);
  equipe.listarParticipantes.mockResolvedValue([]);
  buscarCardsVinculados.mockResolvedValue([{ id: ID }]);
  registrarModulos([criarModuloFalso()]);
});

describe.each(ROTAS)('%s %s', (method, url, payload) => {
  it('sem a flag vinculo_entidade → 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(queries.withKanbanTransaction).not.toHaveBeenCalled();
    expect(buscarCardsVinculados).not.toHaveBeenCalled();
  });

  it('módulo Kanban desligado → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
  });
});

describe('vínculos: sucesso', () => {
  it.each([
    ['OPERADOR', false],
    ['DONO', true],
  ])('GET como %s busca com todosOsQuadros=%s', async (papel, todosOsQuadros) => {
    const token = papel === 'DONO' ? tokenDono : tokenOperador;
    const resposta = await pedir('GET', LISTA, undefined, token);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual([{ id: ID }]);

    expect(buscarCardsVinculados).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT }),
      ENTIDADE,
      { todosOsQuadros },
    );
  });

  it('GET de registro que o usuário não enxerga devolve vazio', async () => {
    const resposta = await pedir(
      'GET',
      `/kanban/vinculos?entidadeTipo=outro&entidadeId=${REGISTRO}`,
    );

    expect(resposta.json().data).toEqual([]);
    expect(buscarCardsVinculados).not.toHaveBeenCalled();
  });

  it.each([
    ['PUT', ENTIDADE, ENTIDADE],
    ['DELETE', undefined, {}],
  ])('%s grava pelo card.link', async (method, payload, gravado) => {
    executarComEvento.mockResolvedValueOnce({
      value: { id: ID },
      event: { tenantId: TENANT, type: 'card.link', boardId: ID },
    });

    const resposta = await pedir(method, CARD, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(executarComEvento).toHaveBeenCalledWith(
      TENANT,
      'card.link',
      ID,
      gravado,
      expect.objectContaining({ userId: OPERADOR }),
    );
  });
});

describe('vínculos: papel e acesso', () => {
  it.each(ESCRITAS)('%s %s: OPERADOR leitor → 403', async (method, url, payload) => {
    equipe.listarParticipantes.mockResolvedValue([
      { id: OPERADOR, ativo: true, permissao: 'leitor' },
    ]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it.each(ESCRITAS)('%s %s: OPERADOR fora da equipe → 404', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(resposta.json().error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
  });

  it('PUT de registro que o usuário não enxerga → 404, sem gravar', async () => {
    const resposta = await pedir('PUT', CARD, { ...ENTIDADE, entidadeTipo: 'outro' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(queries.withKanbanTransaction).not.toHaveBeenCalled();
  });
});

describe('vínculos: validação na borda', () => {
  it.each([
    ['GET', '/kanban/vinculos'],
    ['GET', '/kanban/vinculos?entidadeTipo=falsa&entidadeId=abc'],
    ['PUT', CARD, { entidadeTipo: 'falsa' }],
    ['PUT', CARD, { ...ENTIDADE, tenantId: TENANT }],
    ['PUT', '/kanban/cards/abc/vinculo', ENTIDADE],
    ['DELETE', '/kanban/cards/abc/vinculo'],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
