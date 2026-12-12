import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { loadEnv } from '#core/config/env.js';
import { AppError } from '#core/errors/app-error.js';
import {
  calcularOnboarding,
  dispensarOnboarding,
  resumosDosTenants,
} from '#core/onboarding/onboarding.js';
import { TenantManagement } from '#core/tenant/management.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('#core/onboarding/onboarding.js', () => ({
  calcularOnboarding: vi.fn(),
  dispensarOnboarding: vi.fn(),
  resumoOnboarding: vi.fn(),
  resumosDosTenants: vi.fn(),
}));

vi.mock('#core/tenant/management.js', async (importOriginal) => {
  const original = await importOriginal();

  return {
    ...original,
    TenantManagement: { listTenants: vi.fn(), getTenantById: vi.fn() },
  };
});

const TENANT = '00000000-0000-0000-0000-000000000001';
const OUTRO_TENANT = '00000000-0000-0000-0000-000000000009';
const SCORE_PARCIAL = 72;
const PESO_WHATSAPP = 25;

const ONBOARDING = {
  itens: [
    {
      chave: 'whatsapp_conectado',
      modulo: 'atendimento',
      obrigatorio: true,
      peso: PESO_WHATSAPP,
      pesoEfetivo: PESO_WHATSAPP,
      estado: 'feito',
    },
  ],
  score: SCORE_PARCIAL,
  obrigatoriosFeitos: true,
  obrigatoriosPendentes: [],
  podeDispensar: true,
  oculto: false,
  dispensadoEm: null,
  conclusao: null,
};

let app;
const tokens = {};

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

  for (const role of [ROLES.MASTER, ROLES.DONO, ROLES.OPERADOR]) {
    tokens[role] = signAccessToken(app, { tenantId: TENANT, userId: `u-${role}`, role });
  }
});

afterAll(() => app.close());

beforeEach(() => {
  vi.clearAllMocks();
  calcularOnboarding.mockResolvedValue(ONBOARDING);
});

/** @param {string} role */
const como = (role) => ({ authorization: `Bearer ${tokens[role]}` });

/** @param {string} method @param {string} url @param {string} role */
const pedir = (method, url, role) => app.inject({ method, url, headers: como(role) });

describe('GET /onboarding (só DONO)', () => {
  it('o DONO lê o checklist do próprio tenant (o tenant vem do token)', async () => {
    const resposta = await pedir('GET', '/onboarding', ROLES.DONO);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(ONBOARDING);
    expect(calcularOnboarding).toHaveBeenCalledWith(TENANT);
  });

  it.each([ROLES.OPERADOR, ROLES.MASTER])('%s → 403', async (role) => {
    const resposta = await pedir('GET', '/onboarding', role);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(calcularOnboarding).not.toHaveBeenCalled();
  });

  it('sem token → 401', async () => {
    const resposta = await app.inject({ method: 'GET', url: '/onboarding' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });
});

describe('POST /onboarding/dispensar (só DONO)', () => {
  it('com os obrigatórios feitos → 200 com o checklist oculto', async () => {
    const dispensado = {
      ...ONBOARDING,
      oculto: true,
      podeDispensar: false,
      dispensadoEm: '2026-12-11T12:00:00.000Z',
      conclusao: {
        concluidoEm: '2026-12-11T12:00:00.000Z',
        score: SCORE_PARCIAL,
        motivo: 'dispensa',
      },
    };

    dispensarOnboarding.mockResolvedValue(dispensado);

    const resposta = await pedir('POST', '/onboarding/dispensar', ROLES.DONO);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(dispensado);
    expect(dispensarOnboarding).toHaveBeenCalledWith(TENANT);
  });

  it('obrigatório pendente → 409 ONBOARDING_OBRIGATORIOS_PENDENTES com as chaves', async () => {
    dispensarOnboarding.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.ONBOARDING_OBRIGATORIOS_PENDENTES,
        message: 'Conclua os itens obrigatórios antes de dispensar o guia',
        details: { pendentes: ['lead_respondido'] },
      }),
    );

    const resposta = await pedir('POST', '/onboarding/dispensar', ROLES.DONO);

    expect(resposta.statusCode).toBe(HTTP_STATUS.CONFLICT);

    expect(resposta.json().error).toMatchObject({
      code: ERROR_CODES.ONBOARDING_OBRIGATORIOS_PENDENTES,
      details: { pendentes: ['lead_respondido'] },
    });
  });

  it.each([ROLES.OPERADOR, ROLES.MASTER])('%s → 403', async (role) => {
    const resposta = await pedir('POST', '/onboarding/dispensar', role);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(dispensarOnboarding).not.toHaveBeenCalled();
  });
});

describe('painel do MASTER', () => {
  it('GET /admin/tenants/:id/onboarding: o MASTER vê o de qualquer tenant', async () => {
    TenantManagement.getTenantById.mockResolvedValue({ id: OUTRO_TENANT });

    const resposta = await pedir('GET', `/admin/tenants/${OUTRO_TENANT}/onboarding`, ROLES.MASTER);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(ONBOARDING);
    expect(TenantManagement.getTenantById).toHaveBeenCalledWith(OUTRO_TENANT);
    expect(calcularOnboarding).toHaveBeenCalledWith(OUTRO_TENANT);
  });

  it('tenant que não existe → 404 sem calcular', async () => {
    TenantManagement.getTenantById.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.NOT_FOUND,
        code: ERROR_CODES.RESOURCE_NOT_FOUND,
        message: 'Tenant não encontrado',
      }),
    );

    const resposta = await pedir('GET', `/admin/tenants/${OUTRO_TENANT}/onboarding`, ROLES.MASTER);

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(calcularOnboarding).not.toHaveBeenCalled();
  });

  it('id inválido → 400', async () => {
    const resposta = await pedir('GET', '/admin/tenants/nao-e-uuid/onboarding', ROLES.MASTER);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it.each([ROLES.DONO, ROLES.OPERADOR])('%s → 403 no onboarding de tenant', async (role) => {
    const resposta = await pedir('GET', `/admin/tenants/${TENANT}/onboarding`, role);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('a listagem de tenants traz o score e a conclusão de cada um', async () => {
    const conclusao = {
      concluidoEm: '2026-12-10T12:00:00.000Z',
      score: SCORE_PARCIAL,
      motivo: 'dispensa',
    };

    TenantManagement.listTenants.mockResolvedValue([
      { id: TENANT, nome: 'A' },
      { id: OUTRO_TENANT, nome: 'B' },
    ]);

    resumosDosTenants.mockResolvedValue(
      new Map([
        [TENANT, { score: SCORE_PARCIAL, conclusao }],
        [OUTRO_TENANT, { score: 0, conclusao: null }],
      ]),
    );

    const resposta = await pedir('GET', '/admin/tenants', ROLES.MASTER);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(resposta.json().data).toEqual([
      { id: TENANT, nome: 'A', onboarding: { score: SCORE_PARCIAL, conclusao } },
      { id: OUTRO_TENANT, nome: 'B', onboarding: { score: 0, conclusao: null } },
    ]);

    expect(resumosDosTenants).toHaveBeenCalledWith([TENANT, OUTRO_TENANT]);
  });
});
