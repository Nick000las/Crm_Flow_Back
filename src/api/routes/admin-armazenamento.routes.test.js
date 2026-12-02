import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { resumoDoArmazenamento } from '#core/armazenamento/armazenamento.js';
import { COTA_PADRAO_BYTES } from '#core/armazenamento/constants.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('#core/armazenamento/armazenamento.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resumoDoArmazenamento: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const BYTES_MAIOR = 2000;
const BYTES_MENOR = 1000;
const ARQUIVOS_MAIOR = 2;
const MAIOR = { bytes: BYTES_MAIOR, arquivos: ARQUIVOS_MAIOR };
const MENOR = { bytes: BYTES_MENOR, arquivos: 1 };
const RESUMO = {
  usadoBytes: MAIOR.bytes + MENOR.bytes,
  cotaBytes: COTA_PADRAO_BYTES,
  percentual: 0,
  porTenant: [
    { tenantId: '00000000-0000-4000-8000-0000000000a1', nome: 'Maior', ...MAIOR },
    { tenantId: '00000000-0000-4000-8000-0000000000a2', nome: 'Menor', ...MENOR },
  ],
};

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

describe('GET /admin/armazenamento', () => {
  it('MASTER: 200 com uso, cota, percentual e a lista por tenant', async () => {
    vi.mocked(resumoDoArmazenamento).mockResolvedValue(RESUMO);

    const resposta = await app.inject({
      method: 'GET',
      url: '/admin/armazenamento',
      headers: { authorization: `Bearer ${tokenMaster}` },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(RESUMO);
  });

  it('DONO: 403, sem ler nada', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/admin/armazenamento',
      headers: { authorization: `Bearer ${tokenDono}` },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resumoDoArmazenamento).not.toHaveBeenCalled();
  });

  it('sem login: 401', async () => {
    const resposta = await app.inject({ method: 'GET', url: '/admin/armazenamento' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });
});
