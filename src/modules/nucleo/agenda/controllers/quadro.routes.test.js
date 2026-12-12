import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { listarReservasDoPeriodo, montarQuadro } from '../services/quadro.service.js';

/**
 * Rotas de leitura da tela da agenda (S2-B03): flag, papéis, validação na borda e o autor que chega
 * ao service. Service mockado: a regra tem teste de banco.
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

vi.mock('../services/quadro.service.js', () => ({
  listarReservasDoPeriodo: vi.fn(),
  montarQuadro: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
let app;
let tokenOperador;

const autorizado = () => ({ authorization: `Bearer ${tokenOperador}` });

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

  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-op', role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyFeatures.mockResolvedValue([{ featureKey: 'agenda.base' }]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'agenda' }]);

  listarReservasDoPeriodo.mockResolvedValue({ itens: [], truncado: false });
  montarQuadro.mockResolvedValue({ dias: [], recursos: [], reservas: [], truncado: false });
});

describe('rotas de leitura da tela da agenda (S2-B03)', () => {
  const pegar = (url, headers = autorizado()) => app.inject({ method: 'GET', url, headers });

  it('sem a flag agenda.base: 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await pegar('/agenda/quadro?data=2030-01-10');

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(montarQuadro).not.toHaveBeenCalled();
  });

  it('sem o módulo agenda contratado a rota some (403)', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await pegar('/agenda/reservas?de=2030-01-10&ate=2030-01-11');

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(listarReservasDoPeriodo).not.toHaveBeenCalled();
  });

  it('sem token: 401', async () => {
    const resposta = await pegar('/agenda/quadro?data=2030-01-10', {});

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it('lista por período com o autor do token', async () => {
    const resposta = await pegar(
      '/agenda/reservas?de=2030-01-10&ate=2030-01-17&recursoId=00000000-0000-0000-0000-0000000000b1',
    );

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(listarReservasDoPeriodo).toHaveBeenCalledWith(
      TENANT,
      { de: '2030-01-10', ate: '2030-01-17', recursoId: '00000000-0000-0000-0000-0000000000b1' },
      { usuarioId: 'u-op', papel: 'OPERADOR' },
    );
  });

  it('quadro: dias padrão 1 e limite de 31', async () => {
    await pegar('/agenda/quadro?data=2030-01-10');

    expect(montarQuadro).toHaveBeenCalledWith(
      TENANT,
      { data: '2030-01-10', dias: 1 },
      { usuarioId: 'u-op', papel: 'OPERADOR' },
    );

    for (const url of [
      '/agenda/quadro?data=2030-01-10&dias=32',
      '/agenda/quadro?data=2030-01-10&dias=0',
      '/agenda/quadro?data=10/01/2030',
      '/agenda/quadro',
      '/agenda/quadro?data=2030-01-10&recursoId=abc',
      '/agenda/reservas?de=2030-01-10',
    ]) {
      const ruim = await pegar(url);

      expect(ruim.statusCode, url).toBe(HTTP_STATUS.BAD_REQUEST);
    }
  });
});
