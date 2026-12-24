import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as pontuacao from '../services/pontuacao-conversa.service.js';
import * as visibilidade from '../services/visibilidade-pipeline.service.js';

/**
 * Rotas de leitura da pontuação pela conversa (S2-E06): acesso, validação, ator do token e
 * resposta sem cache. Não há flag na rota (a regra é do service). Service mockado.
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

vi.mock('../services/pontuacao-conversa.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  lerScoreDoLead: vi.fn(),
  lerScoresDosLeads: vi.fn(),
}));

vi.mock('../services/visibilidade-pipeline.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  garantirPessoaVisivel: vi.fn(),
  garantirOportunidadeVisivel: vi.fn(),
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

  for (const modulo of [pontuacao, visibilidade]) {
    for (const funcao of Object.values(modulo).filter((item) => vi.isMockFunction(item))) {
      funcao.mockReset();
      funcao.mockResolvedValue({ id: ID });
    }
  }
});

const DA_PESSOA = [
  'GET',
  `/crm/leads/${ID}/pontuacao-da-conversa`,
  undefined,
  () => pontuacao.lerScoreDoLead,
];
const EM_LOTE = [
  'GET',
  `/crm/pontuacao-da-conversa?leadIds=${ID}`,
  undefined,
  () => pontuacao.lerScoresDosLeads,
];

describe.each([DA_PESSOA, EM_LOTE])('%s %s: acesso', (method, url, payload, servico) => {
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

const ator = { tenantId: TENANT, usuarioId: 'u-op', papel: 'OPERADOR', origem: 'usuario' };

describe('pontuação: sucesso', () => {
  it('a de uma pessoa, sem cache', async () => {
    const resposta = await pedir(
      'GET',
      `/crm/leads/${ID}/pontuacao-da-conversa`,
      undefined,
      tokenOperador,
    );

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(pontuacao.lerScoreDoLead).toHaveBeenCalledWith(ator, { pessoaId: ID });
  });

  it('em lote, devolve { itens }', async () => {
    pontuacao.lerScoresDosLeads.mockResolvedValue([{ pessoaId: ID }]);

    const resposta = await pedir(
      'GET',
      `/crm/pontuacao-da-conversa?leadIds=${ID},${OUTRO}`,
      undefined,
      tokenOperador,
    );

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(resposta.json().data).toEqual({ itens: [{ pessoaId: ID }] });
    expect(pontuacao.lerScoresDosLeads).toHaveBeenCalledWith(ator, [ID, OUTRO]);
  });
});

describe('visibilidade por funil', () => {
  it.each([DA_PESSOA])(
    '%s %s: oculto → 404 e o service não roda',
    async (method, url, payload, servico) => {
      const oculto = erroNaoEncontrado('oculto');

      visibilidade.garantirPessoaVisivel.mockRejectedValue(oculto);
      visibilidade.garantirOportunidadeVisivel.mockRejectedValue(oculto);

      const resposta = await pedir(method, url, payload, tokenOperador);

      expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
      expect(servico()).not.toHaveBeenCalled();
    },
  );
});

describe('validação na borda', () => {
  it.each([
    ['GET', '/crm/leads/abc/pontuacao-da-conversa'],
    ['GET', '/crm/pontuacao-da-conversa'],
    ['GET', '/crm/pontuacao-da-conversa?leadIds=abc'],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
