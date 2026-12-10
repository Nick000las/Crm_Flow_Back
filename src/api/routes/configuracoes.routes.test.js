import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { loadEnv } from '#core/config/env.js';
import {
  listarHistoricoDaEmpresa,
  obterConfiguracaoDaEmpresa,
  restaurarVersaoDaEmpresa,
  salvarConfiguracaoDaEmpresa,
} from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

// O papel é conferido de verdade (`exigirPapel`); só os casos de uso são simulados.
vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js', async (original) => ({
  ...(await original()),
  listarHistoricoDaEmpresa: vi.fn(),
  obterConfiguracaoDaEmpresa: vi.fn(),
  restaurarVersaoDaEmpresa: vi.fn(),
  salvarConfiguracaoDaEmpresa: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const USUARIO = '00000000-0000-0000-0000-000000000002';
const CHAVE = 'crm.funis.limite';
const ROTA = `/configuracoes/${CHAVE}`;
const LIMITE = 7;
const VERSAO = 3;
const HISTORICO_LIMITE = 10;
const ACIMA_DO_MAXIMO = 101;
const CONFIGURACAO = { chave: CHAVE, valor: LIMITE, fonte: 'tenant', versao: VERSAO };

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
  vi.mocked(obterConfiguracaoDaEmpresa).mockResolvedValue(CONFIGURACAO);
  vi.mocked(salvarConfiguracaoDaEmpresa).mockResolvedValue(CONFIGURACAO);
  vi.mocked(restaurarVersaoDaEmpresa).mockResolvedValue(CONFIGURACAO);
  vi.mocked(listarHistoricoDaEmpresa).mockResolvedValue([]);
});

describe('GET /configuracoes/:chave', () => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method: 'GET', url: ROTA });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it.each(['DONO', 'OPERADOR'])('%s lê, sem cache no navegador', async (role) => {
    const resposta = await app.inject({ method: 'GET', url: ROTA, headers: cabecalho({ role }) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(resposta.json().data).toEqual(CONFIGURACAO);

    expect(obterConfiguracaoDaEmpresa).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role },
      CHAVE,
    );
  });

  it.each([
    ['MASTER da empresa', { role: 'MASTER' }],
    ['MASTER sem empresa', { role: 'MASTER', tenantId: null }],
  ])('%s → 403 que explica', async (_caso, dados) => {
    const resposta = await app.inject({ method: 'GET', url: ROTA, headers: cabecalho(dados) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    expect(resposta.json().error).toMatchObject({
      code: ERROR_CODES.FORBIDDEN,
      message: expect.stringContaining('usuário da empresa'),
    });

    expect(obterConfiguracaoDaEmpresa).not.toHaveBeenCalled();
  });

  it('chave em formato inválido → 400', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/configuracoes/CRM%20X',
      headers: cabecalho({ role: 'DONO' }),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(obterConfiguracaoDaEmpresa).not.toHaveBeenCalled();
  });
});

describe('PUT /configuracoes/:chave', () => {
  it('DONO grava com o contexto do token', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: ROTA,
      headers: cabecalho({ role: 'DONO' }),
      payload: { valor: LIMITE, versaoAtual: VERSAO },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(salvarConfiguracaoDaEmpresa).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'DONO' },
      CHAVE,
      { valor: LIMITE, versaoAtual: VERSAO },
    );
  });

  it('OPERADOR → 403 "peça ao dono", mesmo com corpo inválido', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: ROTA,
      headers: cabecalho({ role: 'OPERADOR' }),
      payload: { lixo: true },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.message).toContain('Peça ao dono');
    expect(salvarConfiguracaoDaEmpresa).not.toHaveBeenCalled();
  });

  it('MASTER → 403', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: ROTA,
      headers: cabecalho({ role: 'MASTER' }),
      payload: { valor: LIMITE },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it.each([
    ['sem valor', {}, 'valor'],
    ['campo desconhecido', { valor: LIMITE, autor: 'x' }, '_form'],
    ['versaoAtual negativa', { valor: LIMITE, versaoAtual: -1 }, 'versaoAtual'],
  ])('corpo inválido (%s) → 400', async (_caso, payload, campo) => {
    const resposta = await app.inject({
      method: 'PUT',
      url: ROTA,
      headers: cabecalho({ role: 'DONO' }),
      payload,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(resposta.json().error.fields).toHaveProperty(campo);
    expect(salvarConfiguracaoDaEmpresa).not.toHaveBeenCalled();
  });
});

describe('GET /configuracoes/:chave/historico', () => {
  it('OPERADOR lê o histórico, com limite', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: `${ROTA}/historico?limite=${HISTORICO_LIMITE}`,
      headers: cabecalho({ role: 'OPERADOR' }),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(listarHistoricoDaEmpresa).toHaveBeenCalledWith(expect.anything(), CHAVE, {
      limite: HISTORICO_LIMITE,
    });
  });

  it('limite acima do máximo → 400', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: `${ROTA}/historico?limite=${ACIMA_DO_MAXIMO}`,
      headers: cabecalho({ role: 'DONO' }),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});

describe('POST /configuracoes/:chave/restaurar', () => {
  it('DONO restaura uma versão', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: `${ROTA}/restaurar`,
      headers: cabecalho({ role: 'DONO' }),
      payload: { versao: 1 },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(restaurarVersaoDaEmpresa).toHaveBeenCalledWith(expect.anything(), CHAVE, {
      versao: 1,
    });
  });

  it('OPERADOR → 403', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: `${ROTA}/restaurar`,
      headers: cabecalho({ role: 'OPERADOR' }),
      payload: { versao: 1 },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(restaurarVersaoDaEmpresa).not.toHaveBeenCalled();
  });

  it.each([{}, { versao: 0 }, { versao: '1' }])('corpo %j → 400', async (payload) => {
    const resposta = await app.inject({
      method: 'POST',
      url: `${ROTA}/restaurar`,
      headers: cabecalho({ role: 'DONO' }),
      payload,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.fields).toHaveProperty('versao');
    expect(restaurarVersaoDaEmpresa).not.toHaveBeenCalled();
  });
});
