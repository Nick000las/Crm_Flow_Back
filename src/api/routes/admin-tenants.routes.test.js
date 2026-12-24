import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { loadEnv } from '#core/config/env.js';
import { TenantManagement } from '#core/tenant/management.js';
import { provisionarTenant } from '#core/tenant/provisioning.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('#core/tenant/management.js', async (importOriginal) => {
  const original = await importOriginal();

  return {
    ...original,
    TenantManagement: {
      atualizarTenant: vi.fn(),
      atualizarFeaturesTenant: vi.fn(),
      listTenants: vi.fn(),
      getTenantById: vi.fn(),
      atualizarStatusTenant: vi.fn(),
      atualizarModulosTenant: vi.fn(),
      desligarModuleTenant: vi.fn(),
      deleteTenant: vi.fn(),
    },
  };
});

vi.mock('#core/tenant/provisioning.js', () => ({ provisionarTenant: vi.fn() }));

const TENANT = '00000000-0000-0000-0000-000000000001';

let app;
let tokenMaster;
let tokenDono;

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

  tokenMaster = signAccessToken(app, { tenantId: TENANT, userId: 'u-m', role: 'MASTER' });
  tokenDono = signAccessToken(app, { tenantId: TENANT, userId: 'u-d', role: 'DONO' });
});

afterAll(() => app.close());

beforeEach(() => vi.clearAllMocks());

const comoMaster = () => ({ authorization: `Bearer ${tokenMaster}` });

describe('feature flags no admin', () => {
  it('GET /admin/features devolve o catálogo declarado pelos módulos', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/admin/features',
      headers: comoMaster(),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toContainEqual({ moduleKey: 'crm', featureKey: 'crm.layout' });
  });

  it('só MASTER mexe em flags', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}/features`,
      headers: { authorization: `Bearer ${tokenDono}` },
      payload: { features: [] },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(TenantManagement.atualizarFeaturesTenant).not.toHaveBeenCalled();
  });

  it('PUT /admin/tenants/:id/features repassa a lista e devolve as ligadas', async () => {
    TenantManagement.atualizarFeaturesTenant.mockResolvedValue(['crm.listas']);

    const resposta = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}/features`,
      headers: comoMaster(),
      payload: { features: ['crm.listas'] },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ features: ['crm.listas'] });
    expect(TenantManagement.atualizarFeaturesTenant).toHaveBeenCalledWith(TENANT, ['crm.listas']);
  });

  it('PUT sem a lista → 400', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}/features`,
      headers: comoMaster(),
      payload: {},
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});

describe('fuso horário do tenant', () => {
  it('aceita nome IANA e grava a forma canônica', async () => {
    TenantManagement.atualizarTenant.mockResolvedValue({ id: TENANT });

    const resposta = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}`,
      headers: comoMaster(),
      payload: { fusoHorario: 'america/manaus' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(TenantManagement.atualizarTenant).toHaveBeenCalledWith(TENANT, {
      fusoHorario: 'America/Manaus',
    });
  });

  it('rejeita fuso inexistente com erro no campo', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}`,
      headers: comoMaster(),
      payload: { fusoHorario: 'Marte/Olympus' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.fields).toHaveProperty('fusoHorario');
    expect(TenantManagement.atualizarTenant).not.toHaveBeenCalled();
  });
});

const NOVA_EMPRESA = {
  nome: 'Empresa',
  subdomain: 'empresa',
  owner: { nome: 'Responsável', email: 'Dono@Exemplo.com' },
  modulosContratados: ['crm'],
};

/** método, URL, payload, função chamada, argumentos esperados, status de sucesso. */
const ROTAS = [
  ['GET', '/admin/tenants', undefined, () => TenantManagement.listTenants, [], HTTP_STATUS.OK],
  [
    'POST',
    '/admin/tenants',
    NOVA_EMPRESA,
    () => provisionarTenant,
    [{ ...NOVA_EMPRESA, owner: { nome: 'Responsável', email: 'dono@exemplo.com' } }],
    HTTP_STATUS.CREATED,
  ],
  [
    'GET',
    `/admin/tenants/${TENANT}`,
    undefined,
    () => TenantManagement.getTenantById,
    [TENANT],
    HTTP_STATUS.OK,
  ],
  [
    'PUT',
    `/admin/tenants/${TENANT}/status`,
    { status: 'active' },
    () => TenantManagement.atualizarStatusTenant,
    [TENANT, 'active'],
    HTTP_STATUS.OK,
  ],
  [
    'PUT',
    `/admin/tenants/${TENANT}/modules`,
    { modulosContratados: ['crm'] },
    () => TenantManagement.atualizarModulosTenant,
    [TENANT, ['crm']],
    HTTP_STATUS.OK,
  ],
  [
    'DELETE',
    `/admin/tenants/${TENANT}/modules/crm`,
    undefined,
    () => TenantManagement.desligarModuleTenant,
    [TENANT, 'crm'],
    HTTP_STATUS.OK,
  ],
  [
    'DELETE',
    `/admin/tenants/${TENANT}`,
    undefined,
    () => TenantManagement.deleteTenant,
    [TENANT],
    HTTP_STATUS.OK,
  ],
];

describe.each(ROTAS)('%s %s', (method, url, payload, funcao, argumentos, sucesso) => {
  it('o MASTER consegue', async () => {
    funcao().mockResolvedValue({ id: TENANT });

    const resposta = await app.inject({ method, url, payload, headers: comoMaster() });

    expect(resposta.statusCode).toBe(sucesso);
    expect(funcao()).toHaveBeenCalledWith(...argumentos);
  });

  it('o DONO é barrado', async () => {
    const resposta = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${tokenDono}` },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(funcao()).not.toHaveBeenCalled();
  });
});

describe('entrada inválida no admin de empresas → 400', () => {
  it.each([
    ['POST', '/admin/tenants', { ...NOVA_EMPRESA, subdomain: 'Com Espaço' }],
    ['GET', '/admin/tenants/abc', undefined],
    ['PUT', `/admin/tenants/${TENANT}/status`, { status: 'QUALQUER' }],
    ['PUT', `/admin/tenants/${TENANT}/modules`, { modulosContratados: [] }],
    ['DELETE', '/admin/tenants/abc/modules/crm', undefined],
    ['DELETE', '/admin/tenants/abc', undefined],
  ])('%s %s', async (method, url, payload) => {
    const resposta = await app.inject({ method, url, payload, headers: comoMaster() });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(provisionarTenant).not.toHaveBeenCalled();
    expect(TenantManagement.deleteTenant).not.toHaveBeenCalled();
  });
});
