import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { PREFERENCIAS_INTERFACE } from '#core/auth/constants.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { atualizarPreferencias, obterPreferencias } from '../services/preferencias.service.js';

vi.mock('../services/preferencias.service.js', () => ({
  obterPreferencias: vi.fn(),
  atualizarPreferencias: vi.fn(),
}));

const usuario = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
  role: 'OPERADOR',
};

const PADRAO = { menu: { recolhido: false, gruposAbertos: [] } };
const { MAX_GRUPOS_ABERTOS, MAX_TAMANHO_GRUPO } = PREFERENCIAS_INTERFACE;

/** `quantidade` grupos distintos, cada um com `tamanho` caracteres. */
function grupos(quantidade, tamanho = MAX_TAMANHO_GRUPO) {
  return Array.from({ length: quantidade }, (_, i) => `${i}`.padEnd(tamanho, 'x'));
}

function createTestApp() {
  return buildApp({
    config: loadEnv({
      NODE_ENV: 'test',
      APP_NAME: 'crm-flow-back-test',
      HOST: '127.0.0.1',
      PORT: '3000',
      CORS_ORIGIN: 'http://localhost:5173',
      JWT_SECRET: 'access-secret-with-at-least-32-characters',
      JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    }),
    logger: false,
  });
}

/** Abre o app, roda a requisição autenticada como `usuario` e fecha. */
async function requisitar({ method, payload, autenticado = true }) {
  const app = await createTestApp();

  try {
    const headers = autenticado ? { authorization: `Bearer ${signAccessToken(app, usuario)}` } : {};

    return await app.inject({ method, url: '/auth/preferencias', headers, payload });
  } finally {
    await app.close();
  }
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('GET /auth/preferencias', () => {
  it('exige autenticação', async () => {
    const response = await requisitar({ method: 'GET', autenticado: false });

    expect(response.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(response.json().error.code).toBe(ERROR_CODES.AUTH_TOKEN_INVALID);
    expect(obterPreferencias).not.toHaveBeenCalled();
  });

  it('devolve as preferências do usuário do token, sem cache', async () => {
    vi.mocked(obterPreferencias).mockResolvedValue(PADRAO);

    const response = await requisitar({ method: 'GET' });

    expect(response.statusCode).toBe(HTTP_STATUS.OK);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ statusCode: HTTP_STATUS.OK, data: PADRAO });

    expect(obterPreferencias).toHaveBeenCalledWith({
      tenantId: usuario.tenantId,
      userId: usuario.userId,
    });
  });
});

describe('PUT /auth/preferencias', () => {
  it('exige autenticação', async () => {
    const response = await requisitar({
      method: 'PUT',
      payload: { menu: { recolhido: true } },
      autenticado: false,
    });

    expect(response.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(atualizarPreferencias).not.toHaveBeenCalled();
  });

  it('grava parcial para o usuário do token e devolve o resultado mesclado', async () => {
    const salvo = { menu: { recolhido: true, gruposAbertos: ['crm'] } };

    vi.mocked(atualizarPreferencias).mockResolvedValue(salvo);

    const response = await requisitar({ method: 'PUT', payload: { menu: { recolhido: true } } });

    expect(response.statusCode).toBe(HTTP_STATUS.OK);
    expect(response.json().data).toEqual(salvo);

    expect(atualizarPreferencias).toHaveBeenCalledWith({
      tenantId: usuario.tenantId,
      userId: usuario.userId,
      alteracoes: { menu: { recolhido: true } },
    });
  });

  it('remove grupos repetidos antes de gravar', async () => {
    vi.mocked(atualizarPreferencias).mockResolvedValue(PADRAO);

    await requisitar({
      method: 'PUT',
      payload: { menu: { gruposAbertos: ['crm', 'crm', 'agenda'] } },
    });

    expect(atualizarPreferencias).toHaveBeenCalledWith(
      expect.objectContaining({ alteracoes: { menu: { gruposAbertos: ['crm', 'agenda'] } } }),
    );
  });

  it('aceita o limite exato de grupos e de caracteres', async () => {
    vi.mocked(atualizarPreferencias).mockResolvedValue(PADRAO);

    const response = await requisitar({
      method: 'PUT',
      payload: { menu: { gruposAbertos: grupos(MAX_GRUPOS_ABERTOS) } },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.OK);
  });

  it.each([
    ['sem corpo', undefined],
    ['objeto vazio', {}],
    ['menu vazio', { menu: {} }],
    ['chave desconhecida na raiz', { tema: 'escuro' }],
    ['chave desconhecida no menu', { menu: { recolhido: true, largura: 'grande' } }],
    ['tentativa de escolher outro usuário', { userId: 'outro', menu: { recolhido: true } }],
    ['recolhido que não é booleano', { menu: { recolhido: 'sim' } }],
    ['gruposAbertos que não é lista', { menu: { gruposAbertos: 'crm' } }],
    ['grupo vazio', { menu: { gruposAbertos: [''] } }],
    ['grupo longo demais', { menu: { gruposAbertos: grupos(1, MAX_TAMANHO_GRUPO + 1) } }],
    ['grupos demais', { menu: { gruposAbertos: grupos(MAX_GRUPOS_ABERTOS + 1) } }],
    ['corpo que é lista', [{ menu: { recolhido: true } }]],
  ])('rejeita %s com 400', async (_caso, payload) => {
    const response = await requisitar({ method: 'PUT', payload });

    expect(response.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(response.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(atualizarPreferencias).not.toHaveBeenCalled();
  });
});
