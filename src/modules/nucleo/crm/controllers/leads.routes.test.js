import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { CRM_FEATURES } from '../constants.js';
import * as atividades from '../services/atividades.service.js';
import * as leads from '../services/leads.service.js';
import * as oportunidades from '../services/oportunidades.service.js';
import * as resumo from '../services/resumo-para-conversa.service.js';
import * as visibilidade from '../services/visibilidade-pipeline.service.js';

/**
 * Leitura da ficha (`/crm/leads/:id`, atividades, oportunidades e resumo): acesso, validação na
 * borda, visibilidade por funil e o que chega ao service. Services mockados.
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

vi.mock('../services/leads.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  buscarLeadFormatado: vi.fn(),
}));

vi.mock('../services/atividades.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarAtividades: vi.fn(),
}));

vi.mock('../services/oportunidades.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarOportunidadesDaPessoa: vi.fn(),
  criarOportunidade: vi.fn(),
}));

vi.mock('../services/resumo-para-conversa.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resumirPessoaParaConversa: vi.fn(),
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
  findManyFeatures.mockResolvedValue([{ featureKey: CRM_FEATURES.ATIVIDADES }]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);

  for (const modulo of [leads, atividades, oportunidades, resumo, visibilidade]) {
    for (const funcao of Object.values(modulo).filter((item) => vi.isMockFunction(item))) {
      funcao.mockReset();
      funcao.mockResolvedValue({ id: ID });
    }
  }
});

const FICHA = ['GET', `/crm/leads/${ID}`, undefined, () => leads.buscarLeadFormatado];
const ATIVIDADES = [
  'GET',
  `/crm/leads/${ID}/atividades`,
  undefined,
  () => atividades.listarAtividades,
];
const ROTAS = [
  FICHA,
  [
    'GET',
    `/crm/leads/${ID}/oportunidades`,
    undefined,
    () => oportunidades.listarOportunidadesDaPessoa,
  ],
  ['POST', `/crm/leads/${ID}/oportunidades`, {}, () => oportunidades.criarOportunidade],
  [
    'GET',
    `/crm/leads/${ID}/resumo-para-conversa`,
    undefined,
    () => resumo.resumirPessoaParaConversa,
  ],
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

describe.each([ATIVIDADES])('%s %s: acesso', (method, url, payload, servico) => {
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

  it('sem a flag → 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(servico()).not.toHaveBeenCalled();
  });
});

describe('ficha: sucesso', () => {
  it('lê a ficha com o papel do token', async () => {
    const resposta = await pedir('GET', `/crm/leads/${ID}`, undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(leads.buscarLeadFormatado).toHaveBeenCalledWith(TENANT, ID, { papel: 'OPERADOR' });
  });

  it('lista as atividades', async () => {
    const resposta = await pedir('GET', `/crm/leads/${ID}/atividades`, undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(atividades.listarAtividades).toHaveBeenCalledWith(TENANT, ID);
  });

  it.each([
    ['', false],
    ['?situacao=lixeira', true],
  ])('lista as oportunidades%s', async (query, daLixeira) => {
    const resposta = await pedir('GET', `/crm/leads/${ID}/oportunidades${query}`);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(oportunidades.listarOportunidadesDaPessoa).toHaveBeenCalledWith(TENANT, ID, {
      papel: 'DONO',
      daLixeira,
    });
  });

  it('cria a oportunidade → 201, com o autor do token', async () => {
    const resposta = await pedir(
      'POST',
      `/crm/leads/${ID}/oportunidades`,
      { titulo: ' Plano ', pipelineId: OUTRO },
      tokenOperador,
    );

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(oportunidades.criarOportunidade).toHaveBeenCalledWith(
      TENANT,
      ID,
      { titulo: 'Plano', pipelineId: OUTRO },
      'u-op',
      { papel: 'OPERADOR' },
    );
  });

  it('entrega o resumo para a conversa', async () => {
    const resposta = await pedir('GET', `/crm/leads/${ID}/resumo-para-conversa`);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resumo.resumirPessoaParaConversa).toHaveBeenCalledWith(TENANT, ID, { papel: 'DONO' });
  });
});

describe('visibilidade por funil', () => {
  it.each([...ROTAS, ATIVIDADES])(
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
    ['GET', '/crm/leads/abc'],
    ['GET', '/crm/leads/abc/atividades'],
    ['GET', '/crm/leads/abc/oportunidades'],
    ['GET', `/crm/leads/${ID}/oportunidades?situacao=outra`],
    ['POST', `/crm/leads/${ID}/oportunidades`, { tenantId: OUTRO }],
    ['POST', `/crm/leads/${ID}/oportunidades`, { pipelineId: 'abc' }],
    ['GET', '/crm/leads/abc/resumo-para-conversa'],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
