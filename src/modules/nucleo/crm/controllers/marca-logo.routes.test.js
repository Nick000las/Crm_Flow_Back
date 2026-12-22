import { Buffer } from 'node:buffer';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarTemaDoTenant,
  gravarLogoNoTema,
  removerLogoDoTema,
} from '../adapters/crm-marca.repository.js';
import { MARCA_LOGO } from '../services/marca-logo.service.js';

/**
 * Rotas da logo do PDF (VEN-05): só DONO, tenant vindo do token (o corpo não escolhe tenant),
 * tipo e tamanho validados. O repositório é mockado; a regra de validação tem teste próprio.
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

vi.mock('../adapters/crm-marca.repository.js', () => ({
  buscarTemaDoTenant: vi.fn(),
  gravarLogoNoTema: vi.fn(),
  removerLogoDoTema: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const OUTRO_TENANT = '00000000-0000-0000-0000-0000000000ff';
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('IHDR-resto')]);
const URI_PNG = `data:image/png;base64,${PNG.toString('base64')}`;
const URI_SVG = `data:image/svg+xml;base64,${Buffer.from('<svg onload="x()"/>').toString('base64')}`;
const URI_GRANDE = `data:image/png;base64,${Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.alloc(MARCA_LOGO.TAMANHO_MAXIMO_BYTES),
]).toString('base64')}`;
const ROTA = '/crm/configuracoes/marca/logo';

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
  findManyFeatures.mockResolvedValue([]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);
  buscarTemaDoTenant.mockResolvedValue({ cores: { primaria: '#112233' }, logo: URI_PNG });
  gravarLogoNoTema.mockResolvedValue(1);
  removerLogoDoTema.mockResolvedValue(1);
});

describe('logo da marca: acesso', () => {
  const ROTAS = [
    ['GET', '/crm/configuracoes/marca'],
    ['PUT', ROTA],
    ['DELETE', ROTA],
  ];

  it.each(ROTAS)('sem token em %s %s → 401', async (method, url) => {
    const resposta = await app.inject({ method, url });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it.each(ROTAS)('OPERADOR em %s %s → 403 FORBIDDEN', async (method, url) => {
    const resposta = await app.inject({
      method,
      url,
      headers: autorizado(tokenOperador),
      payload: method === 'PUT' ? { logo: URI_PNG } : undefined,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(gravarLogoNoTema).not.toHaveBeenCalled();
    expect(removerLogoDoTema).not.toHaveBeenCalled();
  });

  it('MASTER também é barrado: a logo é do DONO', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: ROTA,
      headers: autorizado(tokenMaster),
      payload: { logo: URI_PNG },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(gravarLogoNoTema).not.toHaveBeenCalled();
  });
});

describe('logo da marca: rotas do DONO', () => {
  it('GET devolve a logo do tenant do token', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/crm/configuracoes/marca',
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ logo: URI_PNG });
    expect(buscarTemaDoTenant).toHaveBeenCalledWith(TENANT);
  });

  it('PUT grava no tenant do token e ignora tenantId vindo no corpo', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: ROTA,
      headers: autorizado(tokenDono),
      payload: { logo: URI_PNG, tenantId: OUTRO_TENANT },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ logo: URI_PNG });
    expect(gravarLogoNoTema).toHaveBeenCalledWith(TENANT, URI_PNG);
    expect(gravarLogoNoTema).not.toHaveBeenCalledWith(OUTRO_TENANT, expect.anything());
  });

  it('PUT com SVG → 400 VALIDATION_ERROR e motivo tipo_invalido, sem gravar', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: ROTA,
      headers: autorizado(tokenDono),
      payload: { logo: URI_SVG },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(resposta.json().error.details.motivo).toBe(MARCA_LOGO.MOTIVOS.TIPO);
    expect(gravarLogoNoTema).not.toHaveBeenCalled();
  });

  it('PUT acima de 200 KB → 400 com motivo tamanho_excedido, sem gravar', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: ROTA,
      headers: autorizado(tokenDono),
      payload: { logo: URI_GRANDE },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.details.motivo).toBe(MARCA_LOGO.MOTIVOS.TAMANHO);
    expect(gravarLogoNoTema).not.toHaveBeenCalled();
  });

  it('PUT sem o campo logo → 400 tipo_invalido, sem gravar', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: ROTA,
      headers: autorizado(tokenDono),
      payload: {},
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.details.motivo).toBe(MARCA_LOGO.MOTIVOS.TIPO);
    expect(gravarLogoNoTema).not.toHaveBeenCalled();
  });

  it('DELETE remove a logo do tenant do token', async () => {
    const resposta = await app.inject({
      method: 'DELETE',
      url: ROTA,
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ logo: null });
    expect(removerLogoDoTema).toHaveBeenCalledWith(TENANT);
  });
});
