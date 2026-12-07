import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  listarDestinosDaOportunidade,
  removerDestinoDaOportunidade,
  salvarDestinoDaOportunidade,
} from '../services/destino-oportunidade.service.js';

/**
 * Rotas do destino da oportunidade do Assistente (S1-B07/S1-B08): módulo, flag
 * `crm.assistente`, RBAC (DONO e MASTER) e validação na borda. Service mockado.
 */

const findManyModulos = vi.fn();
const findManyFeatures = vi.fn();

vi.mock('../adapters/crm-pipelines.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  buscarPipelinesOcultos: vi.fn().mockResolvedValue([]),
}));

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(() => ({
    tenantModule: { findMany: findManyModulos },
    tenantModuleFeature: { findMany: findManyFeatures },
  })),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('../services/destino-oportunidade.service.js', () => ({
  listarDestinosDaOportunidade: vi.fn(),
  removerDestinoDaOportunidade: vi.fn(),
  salvarDestinoDaOportunidade: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const PIPELINE = '00000000-0000-4000-8000-000000000007';
const COM_FLAG = [{ featureKey: 'crm.assistente' }];
const URL = '/crm/configuracoes/assistente/destinos';
const CORPO = { pipelineId: PIPELINE, statusKey: 'proposta' };
const RESPOSTA = { acoes: [] };

let app;
let tokenDono;
let tokenMaster;
let tokenOperador;

const autorizado = (token) => ({ authorization: `Bearer ${token}` });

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
  tokenMaster = signAccessToken(app, { tenantId: TENANT, userId: 'u-master', role: 'MASTER' });
  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-op', role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyFeatures.mockResolvedValue(COM_FLAG);
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);
  listarDestinosDaOportunidade.mockResolvedValue(RESPOSTA);
  salvarDestinoDaOportunidade.mockResolvedValue(RESPOSTA);
  removerDestinoDaOportunidade.mockResolvedValue(RESPOSTA);
});

const ROTAS = [
  ['GET', URL],
  ['PUT', `${URL}/lead_qualificado`],
  ['DELETE', `${URL}/lead_qualificado`],
];

describe('destino da oportunidade: acesso', () => {
  it.each(ROTAS)('sem token em %s %s → 401', async (method, url) => {
    const resposta = await app.inject({ method, url });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it.each(ROTAS)('OPERADOR em %s %s → 403 FORBIDDEN', async (method, url) => {
    const resposta = await app.inject({
      method,
      url,
      headers: autorizado(tokenOperador),
      payload: method === 'PUT' ? CORPO : undefined,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it.each(ROTAS)('sem a flag em %s %s → 403 FEATURE_NOT_ENABLED', async (method, url) => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await app.inject({
      method,
      url,
      headers: autorizado(tokenDono),
      payload: method === 'PUT' ? CORPO : undefined,
    });

    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(resposta.json().error.details.featureKey).toBe('crm.assistente');
  });
});

describe('destino da oportunidade: rotas', () => {
  it('DONO e MASTER leem', async () => {
    for (const token of [tokenDono, tokenMaster]) {
      const resposta = await app.inject({ method: 'GET', url: URL, headers: autorizado(token) });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
      expect(resposta.json().data).toEqual(RESPOSTA);
    }
  });

  it('PUT repassa a ação, o corpo e o usuário', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: `${URL}/pedido_de_orcamento`,
      headers: autorizado(tokenDono),
      payload: CORPO,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(salvarDestinoDaOportunidade).toHaveBeenCalledWith(
      TENANT,
      'pedido_de_orcamento',
      CORPO,
      'u-dono',
    );
  });

  it.each([
    [`${URL}/outra`, CORPO],
    [`${URL}/lead_qualificado`, { pipelineId: 'x', statusKey: 'proposta' }],
    [`${URL}/lead_qualificado`, { pipelineId: PIPELINE }],
    [`${URL}/lead_qualificado`, { ...CORPO, extra: true }],
  ])('PUT %s com %o → 400', async (url, payload) => {
    const resposta = await app.inject({
      method: 'PUT',
      url,
      headers: autorizado(tokenDono),
      payload,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(salvarDestinoDaOportunidade).not.toHaveBeenCalled();
  });

  it('DELETE remove a ação', async () => {
    const resposta = await app.inject({
      method: 'DELETE',
      url: `${URL}/lead_qualificado`,
      headers: autorizado(tokenMaster),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(removerDestinoDaOportunidade).toHaveBeenCalledWith(TENANT, 'lead_qualificado');
  });
});
