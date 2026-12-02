import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { listarPendencias } from '#core/anonimizacao/anonimizacao.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('#core/anonimizacao/anonimizacao.js', () => ({
  listarPendencias: vi.fn(),
  registrarPendencias: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const CINCO_TENTATIVAS = 5;
const USUARIO = '00000000-0000-0000-0000-000000000002';
const PENDENCIA = {
  id: '00000000-0000-0000-0000-000000000003',
  pessoaId: '00000000-0000-0000-0000-000000000004',
  modulo: 'atendimento',
  tentativas: CINCO_TENTATIVAS,
  ultimoErro: 'P1001',
  proximaTentativaEm: '2026-11-30T18:00:00.000Z',
  criadaEm: '2026-11-30T12:00:00.000Z',
};
const ROTA = '/anonimizacoes/pendentes';

let app;

/** @param {{ role: string, tenantId?: string | null }} dados */
const cabecalho = ({ role, tenantId = TENANT }) => ({
  authorization: `Bearer ${signAccessToken(app, { tenantId, userId: USUARIO, role })}`,
});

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
});

afterAll(() => app.close());

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listarPendencias).mockResolvedValue([PENDENCIA]);
});

describe('GET /anonimizacoes/pendentes', () => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method: 'GET', url: ROTA });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(listarPendencias).not.toHaveBeenCalled();
  });

  it('OPERADOR → 403', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: ROTA,
      headers: cabecalho({ role: 'OPERADOR' }),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(listarPendencias).not.toHaveBeenCalled();
  });

  it.each(['DONO', 'MASTER'])('%s lê as pendências do tenant do token', async (role) => {
    const resposta = await app.inject({ method: 'GET', url: ROTA, headers: cabecalho({ role }) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual([PENDENCIA]);
    expect(listarPendencias).toHaveBeenCalledWith(TENANT);
  });

  it('MASTER sem empresa no token → 403', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: ROTA,
      headers: cabecalho({ role: 'MASTER', tenantId: null }),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(listarPendencias).not.toHaveBeenCalled();
  });
});
