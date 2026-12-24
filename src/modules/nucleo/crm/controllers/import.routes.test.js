/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
import { Blob, Buffer } from 'node:buffer';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as importacao from '../services/import.service.js';

/**
 * Rotas da importação de leads: só DONO/MASTER, multipart com .xlsx, validação na borda e o que
 * chega ao service. A importação não tem flag. Service mockado.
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

vi.mock('../services/import.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  confirmarImportacao: vi.fn(),
  encerrarImportacao: vi.fn(),
  obterStatusImportacao: vi.fn(),
  previsualizarImportacao: vi.fn(),
  validarImportacao: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ID = '00000000-0000-0000-0000-0000000000a1';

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

  for (const modulo of [importacao]) {
    for (const funcao of Object.values(modulo).filter((item) => vi.isMockFunction(item))) {
      funcao.mockReset();
      funcao.mockResolvedValue({ id: ID });
    }
  }
});

const { FormData } = globalThis;
const CONTEUDO = 'planilha';
const OPCOES = { mapeamento: '{"Nome":"nome"}', estrategiaDuplicata: 'pular' };

function formulario(campos = {}, nomeDoArquivo = 'leads.xlsx') {
  const form = new FormData();

  if (nomeDoArquivo) {
    form.append('arquivo', new Blob([CONTEUDO]), nomeDoArquivo);
  }

  for (const [chave, valor] of Object.entries(campos)) {
    form.append(chave, valor);
  }

  return form;
}

const ROTAS = [
  ['POST', '/crm/import/preview', () => formulario(), () => importacao.previsualizarImportacao],
  ['POST', '/crm/import/validate', () => formulario(OPCOES), () => importacao.validarImportacao],
  ['POST', `/crm/import/${ID}/confirm`, () => ({}), () => importacao.confirmarImportacao],
  ['GET', `/crm/import/${ID}`, () => undefined, () => importacao.obterStatusImportacao],
];

describe.each(ROTAS)('%s %s: acesso', (method, url, corpo, servico) => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method, url, payload: corpo() });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(servico()).not.toHaveBeenCalled();
  });

  it('OPERADOR → 403 FORBIDDEN', async () => {
    const resposta = await pedir(method, url, corpo(), tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(servico()).not.toHaveBeenCalled();
  });

  it('sem o módulo CRM → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await pedir(method, url, corpo());

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
    expect(servico()).not.toHaveBeenCalled();
  });
});

describe('importação: sucesso', () => {
  it('preview entrega o arquivo ao service', async () => {
    const resposta = await pedir('POST', '/crm/import/preview', formulario());

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(importacao.previsualizarImportacao).toHaveBeenCalledWith(TENANT, Buffer.from(CONTEUDO));
  });

  it('validate manda usuário, arquivo e opções já convertidas', async () => {
    const resposta = await pedir('POST', '/crm/import/validate', formulario(OPCOES));

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(importacao.validarImportacao).toHaveBeenCalledWith(
      TENANT,
      'u-dono',
      Buffer.from(CONTEUDO),
      { mapeamento: { Nome: 'nome' }, estrategiaDuplicata: 'pular' },
    );
  });

  it('confirma e consulta o job', async () => {
    const confirma = await pedir('POST', `/crm/import/${ID}/confirm`, { acoes: { 2: 'criar' } });
    const status = await pedir('GET', `/crm/import/${ID}`);

    expect(confirma.statusCode).toBe(HTTP_STATUS.OK);
    expect(status.statusCode).toBe(HTTP_STATUS.OK);

    expect(importacao.confirmarImportacao).toHaveBeenCalledWith(TENANT, ID, {
      acoes: { 2: 'criar' },
    });

    expect(importacao.obterStatusImportacao).toHaveBeenCalledWith(TENANT, ID);
  });
});

describe('importação: validação na borda', () => {
  it.each([
    ['preview sem multipart', '/crm/import/preview', () => ({})],
    ['preview sem arquivo', '/crm/import/preview', () => formulario({ a: 'b' }, null)],
    ['preview com .csv', '/crm/import/preview', () => formulario({}, 'leads.csv')],
    ['validate sem opções', '/crm/import/validate', () => formulario()],
    [
      'validate com mapeamento que não é JSON',
      '/crm/import/validate',
      () => formulario({ ...OPCOES, mapeamento: '{' }),
    ],
    ['confirm com job inválido', '/crm/import/abc/confirm', () => ({})],
    ['confirm com ação inválida', `/crm/import/${ID}/confirm`, () => ({ acoes: { 2: 'x' } })],
  ])('%s → 400', async (_, url, corpo) => {
    const resposta = await pedir('POST', url, corpo());

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(importacao.previsualizarImportacao).not.toHaveBeenCalled();
    expect(importacao.validarImportacao).not.toHaveBeenCalled();
    expect(importacao.confirmarImportacao).not.toHaveBeenCalled();
  });

  it('status com job inválido → 400', async () => {
    const resposta = await pedir('GET', '/crm/import/abc');

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(importacao.obterStatusImportacao).not.toHaveBeenCalled();
  });
});
