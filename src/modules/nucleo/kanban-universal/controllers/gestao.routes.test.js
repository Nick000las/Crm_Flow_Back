/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as equipe from '../adapters/board-members.repository.js';
import { buscarBoardsPorTenant } from '../adapters/boards.repository.js';
import * as queries from '../adapters/kanban.repository.js';
import { executar, executarComEvento } from '../services/native-kanban.service.js';

/**
 * Rotas de gestão do Kanban nativo (quadros, colunas, equipe, relatórios e preferências):
 * módulo desligado, papel, validação na borda e o que chega ao service. Repositórios
 * simulados: a negação por papel e participação roda o service de verdade.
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

vi.mock('../adapters/boards.repository.js', () => ({ buscarBoardsPorTenant: vi.fn() }));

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
const DONO = '00000000-0000-0000-0000-0000000000d1';
const OPERADOR = '00000000-0000-0000-0000-0000000000e1';
const ID = '00000000-0000-0000-0000-0000000000a1';
const OUTRO = '00000000-0000-0000-0000-0000000000b1';

// [método, url, ação, corpo enviado]
const LEITURAS = [
  ['GET', '/kanban/membros', 'members'],
  ['GET', '/kanban/email-preferences', 'email.get'],
  ['GET', `/kanban/boards/${ID}`, 'board.get'],
  ['GET', `/kanban/boards/${ID}/membros`, 'board.members'],
  ['GET', `/kanban/boards/${ID}/arquivados`, 'archive.list'],
  ['GET', `/kanban/boards/${ID}/relatorio`, 'report.get'],
  ['GET', `/kanban/boards/${ID}/metricas`, 'metrics.get'],
];

const GESTAO = [
  ['PATCH', `/kanban/boards/${ID}`, 'board.update', { nome: 'Novo nome' }],
  ['DELETE', `/kanban/boards/${ID}`, 'board.delete'],
  ['PUT', `/kanban/boards/${ID}/membros`, 'board.members.update', { participantes: [OUTRO] }],
  ['POST', `/kanban/boards/${ID}/colunas`, 'column.create', { nome: 'Fazendo' }],
  ['PATCH', `/kanban/boards/${ID}/colunas/reordenar`, 'column.reorder', { ids: [OUTRO] }],
  ['PATCH', `/kanban/colunas/${ID}`, 'column.update', { nome: 'Feito', wipLimit: 3 }],
  ['DELETE', `/kanban/colunas/${ID}`, 'column.delete'],
];

const ESCRITAS = [
  ...GESTAO,
  ['PUT', '/kanban/email-preferences', 'email.update', { enabled: false }],
];

const TODAS = [['GET', '/kanban/boards'], ...LEITURAS, ...ESCRITAS];

let app;
let tokenDono;
let tokenOperador;

const pedir = (method, url, payload, token = tokenDono) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

const idDaRota = (url) => (url.includes(ID) ? ID : undefined);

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

  tokenDono = signAccessToken(app, { tenantId: TENANT, userId: DONO, role: 'DONO' });
  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: OPERADOR, role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyFeatures.mockResolvedValue([]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'kanban_universal' }]);

  for (const funcao of Object.values(queries)) {
    funcao.mockResolvedValue([]);
  }

  queries.withKanbanTransaction.mockImplementation((_tenantId, callback) => callback({}));
  queries.findResourceBoards.mockResolvedValue([{ board_id: ID }]);
  equipe.listarParticipantes.mockResolvedValue([]);
  buscarBoardsPorTenant.mockResolvedValue([{ id: ID, nome: 'Entregas' }]);
});

describe.each(TODAS)('%s %s', (method, url, _acao, payload) => {
  it('módulo desligado → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
    expect(queries.withKanbanTransaction).not.toHaveBeenCalled();
    expect(buscarBoardsPorTenant).not.toHaveBeenCalled();
  });
});

describe('gestão do Kanban: sucesso', () => {
  it('GET /kanban/boards: o OPERADOR lista, com o contexto do token', async () => {
    const resposta = await pedir('GET', '/kanban/boards', undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual([{ id: ID, nome: 'Entregas' }]);

    expect(buscarBoardsPorTenant.mock.calls[0][0]).toMatchObject({
      tenantId: TENANT,
      userId: OPERADOR,
    });
  });

  it.each(LEITURAS)('%s %s → %s', async (method, url, acao) => {
    executar.mockResolvedValueOnce({ id: ID, colunas: [], modelos: [] });

    const resposta = await pedir(method, url);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(executar).toHaveBeenCalledWith(
      TENANT,
      acao,
      idDaRota(url),
      undefined,
      expect.objectContaining({ tenantId: TENANT, userId: DONO }),
    );
  });

  it.each(ESCRITAS)('%s %s → %s', async (method, url, acao, payload) => {
    executarComEvento.mockResolvedValueOnce({
      value: { id: ID },
      event: { tenantId: TENANT, type: acao, boardId: ID },
    });

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(executarComEvento).toHaveBeenCalledWith(
      TENANT,
      acao,
      idDaRota(url),
      payload,
      expect.objectContaining({ tenantId: TENANT, userId: DONO }),
    );
  });
});

describe('gestão do Kanban: papel e participação', () => {
  it.each(GESTAO)('%s %s: OPERADOR → 403', async (method, url, _acao, payload) => {
    const resposta = await pedir(method, url, payload, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(queries.withKanbanTransaction).not.toHaveBeenCalled();
  });

  it('GET /kanban/membros: OPERADOR → 403, sem ler os usuários', async () => {
    const resposta = await pedir('GET', '/kanban/membros', undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(queries.listActiveUsers).not.toHaveBeenCalled();
  });

  it.each(LEITURAS.filter(([, url]) => url.includes(ID)))(
    '%s %s: OPERADOR fora da equipe → 404',
    async (method, url) => {
      const resposta = await pedir(method, url, undefined, tokenOperador);

      expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
      expect(resposta.json().error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
      expect(queries.listSnapshotCards).not.toHaveBeenCalled();
    },
  );
});

describe('gestão do Kanban: validação na borda', () => {
  it.each([
    ['GET', '/kanban/boards/abc'],
    ['GET', '/kanban/boards/abc/membros'],
    ['GET', '/kanban/boards/abc/arquivados'],
    ['GET', '/kanban/boards/abc/relatorio'],
    ['GET', '/kanban/boards/abc/metricas'],
    ['PATCH', `/kanban/boards/${ID}`, {}],
    ['PATCH', `/kanban/boards/${ID}`, { nome: 'A', tenantId: OUTRO }],
    ['DELETE', '/kanban/boards/abc'],
    ['PUT', `/kanban/boards/${ID}/membros`, { participantes: [OUTRO, OUTRO] }],
    ['POST', `/kanban/boards/${ID}/colunas`, { nome: '   ' }],
    ['PATCH', `/kanban/boards/${ID}/colunas/reordenar`, { ids: ['abc'] }],
    ['PATCH', `/kanban/colunas/${ID}`, { nome: 'A', wipLimit: 0 }],
    ['DELETE', '/kanban/colunas/abc'],
    ['PUT', '/kanban/email-preferences', { enabled: 'sim' }],
    ['PUT', '/kanban/email-preferences', { enabled: true, userId: OUTRO }],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(queries.withKanbanTransaction).not.toHaveBeenCalled();
  });
});
