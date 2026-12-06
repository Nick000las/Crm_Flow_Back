import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  criarItem,
  editarItem,
  excluirItem,
  listarItens,
  obterItem,
} from '../services/catalogo.service.js';

/**
 * Testes de rota do catálogo (CAT-01): módulo, flag, RBAC e validação na borda. Service
 * mockado: a regra de negócio tem teste próprio.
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

vi.mock('../services/catalogo.service.js', () => ({
  listarItens: vi.fn(),
  obterItem: vi.fn(),
  criarItem: vi.fn(),
  editarItem: vi.fn(),
  excluirItem: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ITEM = '00000000-0000-0000-0000-0000000000a1';
const COM_FLAG = [{ featureKey: 'crm.catalogo' }];
const PRECO = 15_000;
const PRECO_NEGATIVO = -5;
const LIMITE = 10;
const SO_LEITURA = 2;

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
  listarItens.mockResolvedValue({ itens: [], truncado: false });
  obterItem.mockResolvedValue({ id: ITEM });
  criarItem.mockResolvedValue({ id: ITEM });
  editarItem.mockResolvedValue({ id: ITEM });
  excluirItem.mockResolvedValue({ removido: true });
});

describe('catálogo: acesso', () => {
  const ROTAS = [
    ['GET', '/crm/catalogo'],
    ['GET', `/crm/catalogo/${ITEM}`],
    ['POST', '/crm/catalogo'],
    ['PATCH', `/crm/catalogo/${ITEM}`],
    ['DELETE', `/crm/catalogo/${ITEM}`],
  ];

  it.each(ROTAS)('sem token em %s %s → 401', async (method, url) => {
    const resposta = await app.inject({ method, url });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it('tenant sem o módulo CRM → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await app.inject({
      method: 'GET',
      url: '/crm/catalogo',
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
  });

  it.each(ROTAS)('sem a flag em %s %s → 403 FEATURE_NOT_ENABLED', async (method, url) => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await app.inject({
      method,
      url,
      headers: autorizado(tokenDono),
      payload: method === 'GET' || method === 'DELETE' ? undefined : { nome: 'A', ativo: false },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(resposta.json().error.details.featureKey).toBe('crm.catalogo');
  });

  it.each(ROTAS.slice(SO_LEITURA))(
    'OPERADOR em %s %s → 403 FORBIDDEN, mesmo com a flag',
    async (method, url) => {
      const resposta = await app.inject({
        method,
        url,
        headers: autorizado(tokenOperador),
        payload: method === 'DELETE' ? undefined : { nome: 'A' },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
      expect(criarItem).not.toHaveBeenCalled();
      expect(editarItem).not.toHaveBeenCalled();
      expect(excluirItem).not.toHaveBeenCalled();
    },
  );

  it('OPERADOR sem a flag em escrita recebe FORBIDDEN (papel antes da flag)', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await app.inject({
      method: 'POST',
      url: '/crm/catalogo',
      headers: autorizado(tokenOperador),
      payload: { nome: 'A' },
    });

    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it('OPERADOR lê a lista e um item', async () => {
    for (const url of ['/crm/catalogo', `/crm/catalogo/${ITEM}`]) {
      const resposta = await app.inject({
        method: 'GET',
        url,
        headers: autorizado(tokenOperador),
      });

      expect(resposta.statusCode, url).toBe(HTTP_STATUS.OK);
    }
  });
});

describe('catálogo: rotas', () => {
  it('GET repassa busca, ativo e limite validados', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: `/crm/catalogo?busca=plano&ativo=true&limite=${LIMITE}`,
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(listarItens).toHaveBeenCalledWith(TENANT, {
      busca: 'plano',
      ativo: true,
      limite: LIMITE,
    });
  });

  it.each(['limite=201', 'ativo=talvez'])('GET com %s → 400', async (query) => {
    const resposta = await app.inject({
      method: 'GET',
      url: `/crm/catalogo?${query}`,
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });

  it('GET /:id com id inválido → 400', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/crm/catalogo/nao-e-uuid',
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('DONO e MASTER criam → 201, com o tenant do token', async () => {
    for (const token of [tokenDono, tokenMaster]) {
      const resposta = await app.inject({
        method: 'POST',
        url: '/crm/catalogo',
        headers: autorizado(token),
        payload: { nome: 'Consultoria', preco: { centavos: PRECO, aPartirDe: true } },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    }

    expect(criarItem).toHaveBeenCalledWith(TENANT, {
      nome: 'Consultoria',
      descricao: null,
      preco: { centavos: PRECO, aPartirDe: true },
      ativo: true,
    });
  });

  it.each([
    ['sem nome', {}],
    ['preço negativo', { nome: 'A', preco: { centavos: PRECO_NEGATIVO } }],
    ['tenantId no corpo', { nome: 'A', tenantId: 'outro' }],
  ])('POST %s → 400 e nada é criado', async (_, payload) => {
    const resposta = await app.inject({
      method: 'POST',
      url: '/crm/catalogo',
      headers: autorizado(tokenDono),
      payload,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(criarItem).not.toHaveBeenCalled();
  });

  it('PATCH desativa só com { ativo: false }; corpo vazio → 400', async () => {
    const ok = await app.inject({
      method: 'PATCH',
      url: `/crm/catalogo/${ITEM}`,
      headers: autorizado(tokenDono),
      payload: { ativo: false },
    });
    const vazio = await app.inject({
      method: 'PATCH',
      url: `/crm/catalogo/${ITEM}`,
      headers: autorizado(tokenDono),
      payload: {},
    });

    expect(ok.statusCode).toBe(HTTP_STATUS.OK);
    expect(editarItem).toHaveBeenCalledWith(TENANT, ITEM, { ativo: false });
    expect(vazio.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('DELETE exclui', async () => {
    const resposta = await app.inject({
      method: 'DELETE',
      url: `/crm/catalogo/${ITEM}`,
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(excluirItem).toHaveBeenCalledWith(TENANT, ITEM);
  });
});
