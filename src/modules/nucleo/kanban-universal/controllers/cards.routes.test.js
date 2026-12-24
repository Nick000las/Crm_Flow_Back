import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as equipe from '../adapters/board-members.repository.js';
import * as queries from '../adapters/kanban.repository.js';
import { executar, executarComEvento } from '../services/native-kanban.service.js';

/**
 * Rotas de card e comentário do Kanban nativo: módulo desligado, participação, validação na
 * borda e o que chega ao service. Repositórios simulados: a negação roda o service de verdade.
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

const DATA = '2030-01-10T12:00:00.000Z';

// [método, url, ação, corpo]
const LEITURAS = [
  ['GET', `/kanban/boards/${ID}/cards`, 'card.list'],
  ['GET', `/kanban/cards/${ID}`, 'card.get'],
  ['GET', `/kanban/cards/${ID}/activities`, 'activity.list'],
  ['GET', `/kanban/cards/${ID}/comments`, 'comment.list'],
];

const ESCRITAS = [
  ['POST', `/kanban/boards/${ID}/cards`, 'card.create', { titulo: 'Tarefa', colunaId: OUTRO }],
  [
    'POST',
    `/kanban/boards/${ID}/cards/lote`,
    'card.batch',
    { cards: [{ id: OUTRO, expectedUpdatedAt: DATA }], acao: 'arquivar' },
  ],
  ['PATCH', `/kanban/cards/${ID}`, 'card.update', { titulo: 'Outro título' }],
  ['DELETE', `/kanban/cards/${ID}`, 'card.delete'],
  ['PATCH', `/kanban/cards/${ID}/arquivar`, 'card.archive', { expectedUpdatedAt: DATA }],
  ['PATCH', `/kanban/cards/${ID}/restaurar`, 'card.restore', {}],
  ['POST', `/kanban/cards/${ID}/duplicar`, 'card.duplicate', { modelo: true }],
  ['PUT', `/kanban/cards/${ID}/seguir`, 'card.follow', { seguindo: true }],
  ['POST', `/kanban/cards/${ID}/comments`, 'comment.create', { conteudo: 'Olá' }],
  ['PATCH', `/kanban/comments/${ID}`, 'comment.update', { conteudo: 'Editado' }],
  ['DELETE', `/kanban/comments/${ID}`, 'comment.delete'],
];

let app;
let tokenDono;
let tokenOperador;

const pedir = (method, url, payload, token = tokenDono) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

const membro = (permissao) => [{ id: OPERADOR, ativo: true, permissao }];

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
  queries.findCommentBoard.mockResolvedValue([{ board_id: ID, card_id: OUTRO }]);
  equipe.listarParticipantes.mockResolvedValue([]);
});

describe.each([...LEITURAS, ...ESCRITAS])('%s %s', (method, url, _acao, payload) => {
  it('módulo desligado → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
    expect(queries.withKanbanTransaction).not.toHaveBeenCalled();
  });

  it('OPERADOR fora da equipe → 404', async () => {
    const resposta = await pedir(method, url, payload, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(resposta.json().error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
    expect(queries.listSnapshotCards).not.toHaveBeenCalled();
  });
});

describe('cards do Kanban: sucesso', () => {
  it.each(LEITURAS)('%s %s → %s', async (method, url, acao) => {
    executar.mockResolvedValueOnce({ id: ID });

    const resposta = await pedir(method, url, undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(executar).toHaveBeenCalledWith(
      TENANT,
      acao,
      ID,
      undefined,
      expect.objectContaining({ tenantId: TENANT, userId: OPERADOR }),
    );
  });

  it.each(ESCRITAS)('%s %s → %s', async (method, url, acao, payload) => {
    executarComEvento.mockResolvedValueOnce({
      value: { id: ID },
      event: { tenantId: TENANT, type: acao, boardId: ID },
    });

    const resposta = await pedir(method, url, payload, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(executarComEvento).toHaveBeenCalledWith(
      TENANT,
      acao,
      ID,
      payload,
      expect.objectContaining({ tenantId: TENANT, userId: OPERADOR }),
    );
  });
});

describe('cards do Kanban: papel', () => {
  it.each(ESCRITAS)('%s %s: OPERADOR leitor → 403', async (method, url, _acao, payload) => {
    equipe.listarParticipantes.mockResolvedValue(membro('leitor'));

    const resposta = await pedir(method, url, payload, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(queries.listSnapshotCards).not.toHaveBeenCalled();
  });

  it.each([
    ['PATCH', { conteudo: 'Editado' }],
    ['DELETE', undefined],
  ])('%s /kanban/comments/:id: comentário de outra pessoa → 403', async (method, payload) => {
    equipe.listarParticipantes.mockResolvedValue(membro('editor'));
    queries.findComment.mockResolvedValue([{ usuario_id: DONO, card_id: OUTRO }]);

    const resposta = await pedir(method, `/kanban/comments/${ID}`, payload, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(queries.updateComment).not.toHaveBeenCalled();
    expect(queries.deleteComment).not.toHaveBeenCalled();
  });
});

describe('cards do Kanban: validação na borda', () => {
  it.each([
    ['GET', '/kanban/boards/abc/cards'],
    ['POST', `/kanban/boards/${ID}/cards`, { titulo: 'Sem coluna' }],
    [
      'POST',
      `/kanban/boards/${ID}/cards/lote`,
      { cards: [{ id: OUTRO, expectedUpdatedAt: DATA }], acao: 'mover' },
    ],
    ['GET', '/kanban/cards/abc'],
    ['PATCH', `/kanban/cards/${ID}`, {}],
    ['DELETE', '/kanban/cards/abc'],
    ['GET', '/kanban/cards/abc/activities'],
    ['PATCH', `/kanban/cards/${ID}/arquivar`, { expectedUpdatedAt: 'ontem' }],
    ['PATCH', `/kanban/cards/${ID}/restaurar`, { tenantId: OUTRO }],
    ['POST', `/kanban/cards/${ID}/duplicar`, { modelo: 'sim' }],
    ['PUT', `/kanban/cards/${ID}/seguir`, {}],
    ['GET', '/kanban/cards/abc/comments'],
    ['POST', `/kanban/cards/${ID}/comments`, { conteudo: '  ' }],
    ['PATCH', `/kanban/comments/${ID}`, { conteudo: 'a', usuarioId: OUTRO }],
    ['DELETE', '/kanban/comments/abc'],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(queries.withKanbanTransaction).not.toHaveBeenCalled();
  });
});
