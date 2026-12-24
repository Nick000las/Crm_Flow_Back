import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken, signLoginMfaToken } from '#core/auth/jwt.js';
import { getUserSettings, resendLoginMfaCode } from '#core/auth/login/services/login.service.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('#core/auth/login/services/login.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getUserSettings: vi.fn(),
  resendLoginMfaCode: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const USUARIO = '00000000-0000-0000-0000-0000000000a1';

let app;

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

beforeEach(() => vi.clearAllMocks());

describe('GET /auth/settings', () => {
  it('lê as configurações do usuário do token', async () => {
    getUserSettings.mockResolvedValue({ mfaEnabled: true });

    const token = signAccessToken(app, { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' });
    const resposta = await app.inject({
      method: 'GET',
      url: '/auth/settings?userId=outro',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ mfaEnabled: true });
    expect(getUserSettings).toHaveBeenCalledWith({ userId: USUARIO });
  });

  it('sem token → 401', async () => {
    const resposta = await app.inject({ method: 'GET', url: '/auth/settings' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(getUserSettings).not.toHaveBeenCalled();
  });
});

describe('POST /auth/mfa/resend', () => {
  it('reenvia o código de quem está no cookie e troca o cookie', async () => {
    resendLoginMfaCode.mockResolvedValue({ userId: USUARIO, mfaCodeId: 'novo' });

    const resposta = await app.inject({
      method: 'POST',
      url: '/auth/mfa/resend',
      cookies: { mfa_token: signLoginMfaToken(app, { userId: USUARIO, mfaCodeId: 'antigo' }) },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ resent: true });

    expect(resendLoginMfaCode).toHaveBeenCalledWith(expect.objectContaining({ userId: USUARIO }));

    expect(resposta.cookies).toContainEqual(
      expect.objectContaining({ name: 'mfa_token', httpOnly: true, path: '/auth/mfa' }),
    );
  });

  it.each([
    ['sem cookie', {}],
    ['com cookie forjado', { mfa_token: 'nao-e-um-token' }],
  ])('%s → 401', async (_caso, cookies) => {
    const resposta = await app.inject({ method: 'POST', url: '/auth/mfa/resend', cookies });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(resendLoginMfaCode).not.toHaveBeenCalled();
  });
});
