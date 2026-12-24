import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { CRM_FEATURES } from '../constants.js';
import * as forecast from '../services/forecast.service.js';
import * as assertividade from '../services/forecast-assertividade.service.js';

/**
 * Rotas do forecast (FC2/FC3): flag, papel (assertividade é só da gestão), validação na borda e
 * o contexto do token no service. Services mockados.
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

vi.mock('../services/forecast.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  consultarForecast: vi.fn(),
  listarOportunidadesDoForecast: vi.fn(),
  definirDataPrevistaEmLote: vi.fn(),
}));

vi.mock('../services/forecast-assertividade.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  consultarAssertividade: vi.fn(),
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
  findManyFeatures.mockResolvedValue([{ featureKey: CRM_FEATURES.FORECAST }]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);

  for (const modulo of [forecast, assertividade]) {
    for (const funcao of Object.values(modulo).filter((item) => vi.isMockFunction(item))) {
      funcao.mockReset();
      funcao.mockResolvedValue({ id: ID });
    }
  }
});

const LOTE = { oportunidadeIds: [ID], dataPrevistaFechamento: '2030-01-10' };
const ROTAS = [
  ['GET', '/crm/forecast', undefined, () => forecast.consultarForecast],
  [
    'GET',
    '/crm/forecast/oportunidades?bloco=atrasadas',
    undefined,
    () => forecast.listarOportunidadesDoForecast,
  ],
  ['GET', '/crm/forecast/assertividade', undefined, () => assertividade.consultarAssertividade],
  ['POST', '/crm/forecast/data-prevista', LOTE, () => forecast.definirDataPrevistaEmLote],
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

  it('sem a flag → 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(servico()).not.toHaveBeenCalled();
  });
});

const autor = (role) => expect.objectContaining({ tenantId: TENANT, role });

describe('forecast: sucesso e papel', () => {
  it('OPERADOR consulta o forecast', async () => {
    const resposta = await pedir('GET', '/crm/forecast?de=2030-01', undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(forecast.consultarForecast).toHaveBeenCalledWith(
      autor('OPERADOR'),
      expect.objectContaining({ de: '2030-01' }),
    );
  });

  it('OPERADOR lista as oportunidades de um mês', async () => {
    const resposta = await pedir(
      'GET',
      '/crm/forecast/oportunidades?mes=2030-01&tipo=aberto',
      undefined,
      tokenOperador,
    );

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(forecast.listarOportunidadesDoForecast).toHaveBeenCalledWith(
      autor('OPERADOR'),
      expect.objectContaining({ mes: '2030-01', tipo: 'aberto', pagina: 1 }),
    );
  });

  it('OPERADOR define a data prevista em lote', async () => {
    const resposta = await pedir('POST', '/crm/forecast/data-prevista', LOTE, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(forecast.definirDataPrevistaEmLote).toHaveBeenCalledWith(autor('OPERADOR'), {
      oportunidadeIds: [ID],
      dataPrevistaFechamento: new Date('2030-01-10'),
    });
  });

  it('assertividade: DONO lê, OPERADOR → 403 FORBIDDEN', async () => {
    const negado = await pedir('GET', '/crm/forecast/assertividade', undefined, tokenOperador);

    expect(negado.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(negado.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(assertividade.consultarAssertividade).not.toHaveBeenCalled();

    const ok = await pedir('GET', '/crm/forecast/assertividade');

    expect(ok.statusCode).toBe(HTTP_STATUS.OK);
    expect(assertividade.consultarAssertividade).toHaveBeenCalledWith(autor('DONO'), {});
  });
});

describe('validação na borda', () => {
  it.each([
    ['GET', '/crm/forecast?de=2030-13'],
    ['GET', '/crm/forecast?agrupar=status'],
    ['GET', '/crm/forecast/oportunidades'],
    ['GET', '/crm/forecast/oportunidades?mes=2030-01'],
    ['GET', '/crm/forecast/assertividade?de=ontem'],
    ['POST', '/crm/forecast/data-prevista', {}],
    ['POST', '/crm/forecast/data-prevista', { ...LOTE, oportunidadeIds: [ID, ID] }],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
