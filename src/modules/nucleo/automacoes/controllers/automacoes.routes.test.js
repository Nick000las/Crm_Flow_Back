/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { obterGatilhos, salvarGatilhosDoFunil } from '../services/configuracao.service.js';
import { aprovarExecucao, descartarExecucao, listarExecucoes } from '../services/motor.service.js';

/**
 * Rotas das automações (C15 v1): módulo contratado, papel (só DONO grava e aprova), validação na
 * borda e o ator do token. Services mockados.
 */

const findManyModulos = vi.fn();

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(() => ({
    tenantModule: { findMany: findManyModulos },
    tenantModuleFeature: { findMany: vi.fn().mockResolvedValue([]) },
  })),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('../services/configuracao.service.js', () => ({
  obterGatilhos: vi.fn(),
  salvarGatilhosDoFunil: vi.fn(),
}));

vi.mock('../services/motor.service.js', () => ({
  aprovarExecucao: vi.fn(),
  descartarExecucao: vi.fn(),
  listarExecucoes: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const FUNIL = '00000000-0000-0000-0000-0000000000a1';
const EXECUCAO = '00000000-0000-0000-0000-0000000000b1';

const LEITURAS = [
  ['GET', '/automacoes/gatilhos'],
  ['GET', '/automacoes/execucoes'],
];
const ESCRITAS = [
  ['PUT', `/automacoes/funis/${FUNIL}/gatilhos`, { gatilhos: [] }],
  ['POST', `/automacoes/execucoes/${EXECUCAO}/aprovar`],
  ['POST', `/automacoes/execucoes/${EXECUCAO}/descartar`],
];

let app;
let tokens;

const pedir = (method, url, payload, papel = 'DONO') =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${tokens[papel]}` } });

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

  tokens = Object.fromEntries(
    ['DONO', 'MASTER', 'OPERADOR'].map((role) => [
      role,
      signAccessToken(app, { tenantId: TENANT, userId: `u-${role}`, role }),
    ]),
  );
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyModulos.mockResolvedValue([{ moduleKey: 'automacoes' }]);
  obterGatilhos.mockResolvedValue({ gatilhos: [], versao: 0 });
  salvarGatilhosDoFunil.mockResolvedValue({ gatilhos: [], versao: 1 });
  listarExecucoes.mockResolvedValue({ itens: [] });
  aprovarExecucao.mockResolvedValue({ id: EXECUCAO });
  descartarExecucao.mockResolvedValue({ id: EXECUCAO });
});

describe('rotas das automações: acesso', () => {
  it.each([...LEITURAS, ...ESCRITAS])(
    '%s %s sem o módulo → 403 MODULE_NOT_ENABLED',
    async (method, url, payload) => {
      findManyModulos.mockResolvedValue([]);

      const resposta = await pedir(method, url, payload);

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
    },
  );

  it.each(ESCRITAS)('%s %s: MASTER e OPERADOR → 403', async (method, url, payload) => {
    for (const papel of ['MASTER', 'OPERADOR']) {
      const resposta = await pedir(method, url, payload, papel);

      expect(resposta.json().error.code, papel).toBe(ERROR_CODES.FORBIDDEN);
    }

    expect(salvarGatilhosDoFunil).not.toHaveBeenCalled();
    expect(aprovarExecucao).not.toHaveBeenCalled();
    expect(descartarExecucao).not.toHaveBeenCalled();
  });

  it.each(LEITURAS)('%s %s: OPERADOR lê, sem cache', async (method, url) => {
    const resposta = await pedir(method, url, undefined, 'OPERADOR');

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.headers['cache-control']).toBe('no-store');
  });
});

describe('rotas das automações: chamadas', () => {
  const ator = { tenantId: TENANT, usuarioId: 'u-DONO', papel: 'DONO', origem: 'usuario' };

  it('grava os gatilhos do funil com o ator do token', async () => {
    const resposta = await pedir('PUT', `/automacoes/funis/${FUNIL}/gatilhos`, {
      gatilhos: [],
      versaoAtual: 2,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(salvarGatilhosDoFunil).toHaveBeenCalledWith(ator, FUNIL, {
      gatilhos: [],
      versaoAtual: 2,
    });
  });

  it('aprova e descarta a execução com o ator do token', async () => {
    await pedir('POST', `/automacoes/execucoes/${EXECUCAO}/aprovar`);
    await pedir('POST', `/automacoes/execucoes/${EXECUCAO}/descartar`);

    expect(aprovarExecucao).toHaveBeenCalledWith(ator, EXECUCAO);
    expect(descartarExecucao).toHaveBeenCalledWith(ator, EXECUCAO);
  });

  it('filtra gatilhos e histórico pelo funil', async () => {
    await pedir('GET', `/automacoes/gatilhos?pipelineId=${FUNIL}`);
    await pedir('GET', `/automacoes/execucoes?pipelineId=${FUNIL}&limite=5`);

    expect(obterGatilhos).toHaveBeenCalledWith(TENANT, { pipelineId: FUNIL });
    expect(listarExecucoes).toHaveBeenCalledWith(TENANT, { pipelineId: FUNIL, limite: 5 });
  });

  it.each([
    ['GET', '/automacoes/gatilhos?pipelineId=abc'],
    ['GET', '/automacoes/execucoes?estado=qualquer'],
    ['PUT', `/automacoes/funis/abc/gatilhos`, { gatilhos: [] }],
    ['PUT', `/automacoes/funis/${FUNIL}/gatilhos`, { gatilhos: [], tenantId: FUNIL }],
    ['POST', '/automacoes/execucoes/abc/aprovar'],
    ['POST', '/automacoes/execucoes/abc/descartar'],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
