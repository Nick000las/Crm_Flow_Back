import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { USO_IA } from '../constants.js';
import {
  definirTetoDeIA,
  listarUsoDasEmpresasParaOMaster,
  obterUsoComPermissao,
} from '../services/uso-ia.service.js';

/**
 * Rotas do uso de IA: autenticação, módulo, flag, papel e validação na borda
 * HTTP. O service é mockado; a regra tem testes próprios (unitários e de banco).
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

vi.mock('../adapters/filas.repository.js', () => ({
  enfileirarEntradas: vi.fn(),
  enfileirarMidia: vi.fn(),
  encerrarFilas: vi.fn(),
}));

vi.mock('../services/uso-ia.service.js', () => ({
  obterUsoComPermissao: vi.fn(),
  listarUsoDasEmpresasParaOMaster: vi.fn(),
  definirTetoDeIA: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const OUTRA_EMPRESA = '00000000-0000-4000-8000-000000000002';
const USUARIO_MASTER = '00000000-0000-4000-8000-0000000000a1';
const URL_GESTAO = '/atendimento/uso-ia';
const URL_ADMIN = '/admin/atendimento/uso-ia';
const URL_TETO = `/admin/tenants/${OUTRA_EMPRESA}/atendimento/teto-ia`;
const COM_FLAG_IA = [{ featureKey: 'atendimento.ia' }];
const TOTAL = 12.5;
const TETO_DA_EMPRESA = 100;
const USO = {
  mes: '2026-11',
  totalCentavos: TOTAL,
  tetoCentavos: TETO_DA_EMPRESA,
  percentual: TOTAL,
};
const TOTAL_DA_EMPRESA = 10;
const CENTAVO_QUEBRADO = 10.5;
const TETO = 5_000;

let app;
let tokenDono;
let tokenMaster;
let tokenOperador;

/** @param {string} token */
const autorizado = (token) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  app = await buildApp({
    config: loadEnv({
      NODE_ENV: 'test',
      JWT_SECRET: 'access-secret-with-at-least-32-characters',
      JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    }),
    logger: false,
  });

  tokenDono = signAccessToken(app, { tenantId: TENANT, userId: 'u-dono', role: 'DONO' });
  tokenMaster = signAccessToken(app, { tenantId: TENANT, userId: USUARIO_MASTER, role: 'MASTER' });
  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-op', role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyModulos.mockResolvedValue([{ moduleKey: 'atendimento' }]);
  findManyFeatures.mockResolvedValue(COM_FLAG_IA);
  obterUsoComPermissao.mockResolvedValue({ ...USO, permitido: true });
  listarUsoDasEmpresasParaOMaster.mockResolvedValue([]);
  definirTetoDeIA.mockResolvedValue({ ...USO, permitido: true });
});

describe(`GET ${URL_GESTAO} (gestão da empresa)`, () => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method: 'GET', url: URL_GESTAO });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it('OPERADOR → 403 FORBIDDEN, mesmo com a flag', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: URL_GESTAO,
      headers: autorizado(tokenOperador),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(obterUsoComPermissao).not.toHaveBeenCalled();
  });

  it('sem o módulo atendimento → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await app.inject({
      method: 'GET',
      url: URL_GESTAO,
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
  });

  it('sem a flag atendimento.ia → 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([{ featureKey: 'atendimento.canal_whatsapp' }]);

    const resposta = await app.inject({
      method: 'GET',
      url: URL_GESTAO,
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(obterUsoComPermissao).not.toHaveBeenCalled();
  });

  it.each([
    ['DONO', () => tokenDono],
    ['MASTER', () => tokenMaster],
  ])('%s: 200 com o uso do mês do tenant do token (mês atual por padrão)', async (_p, token) => {
    const resposta = await app.inject({
      method: 'GET',
      url: URL_GESTAO,
      headers: autorizado(token()),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(resposta.json()).toEqual({
      statusCode: HTTP_STATUS.OK,
      data: { ...USO, permitido: true },
    });

    expect(obterUsoComPermissao).toHaveBeenCalledWith(TENANT, undefined);
  });

  it('repassa o mês pedido', async () => {
    await app.inject({
      method: 'GET',
      url: `${URL_GESTAO}?mes=2026-10`,
      headers: autorizado(tokenDono),
    });

    expect(obterUsoComPermissao).toHaveBeenCalledWith(TENANT, '2026-10');
  });

  it.each(['2026-13', '2026-1', 'outubro', '2026-10-01'])('mes=%s → 400', async (mes) => {
    const resposta = await app.inject({
      method: 'GET',
      url: `${URL_GESTAO}?mes=${mes}`,
      headers: autorizado(tokenDono),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(obterUsoComPermissao).not.toHaveBeenCalled();
  });
});

describe(`GET ${URL_ADMIN} (todas as empresas, MASTER)`, () => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method: 'GET', url: URL_ADMIN });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it.each([
    ['DONO', () => tokenDono],
    ['OPERADOR', () => tokenOperador],
  ])('%s → 403', async (_p, token) => {
    const resposta = await app.inject({
      method: 'GET',
      url: URL_ADMIN,
      headers: autorizado(token()),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(listarUsoDasEmpresasParaOMaster).not.toHaveBeenCalled();
  });

  it('MASTER: 200 com a lista (sem exigir o módulo nem a flag no tenant do token)', async () => {
    findManyModulos.mockResolvedValue([]);
    findManyFeatures.mockResolvedValue([]);

    const lista = [
      {
        tenantId: OUTRA_EMPRESA,
        nome: 'Empresa',
        totalCentavos: TOTAL_DA_EMPRESA,
        tetoCentavos: null,
        percentual: null,
        permitido: false,
        motivo: 'teto_nao_definido',
      },
    ];

    listarUsoDasEmpresasParaOMaster.mockResolvedValue(lista);

    const resposta = await app.inject({
      method: 'GET',
      url: `${URL_ADMIN}?mes=2026-10`,
      headers: autorizado(tokenMaster),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(lista);
    expect(listarUsoDasEmpresasParaOMaster).toHaveBeenCalledWith('2026-10');
  });

  it('mês inválido → 400', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: `${URL_ADMIN}?mes=2026-99`,
      headers: autorizado(tokenMaster),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});

describe('PUT /admin/tenants/:tenantId/atendimento/teto-ia', () => {
  /** @param {string} token @param {unknown} payload @param {string} [url] */
  const definir = (token, payload, url = URL_TETO) =>
    app.inject({ method: 'PUT', url, headers: autorizado(token), payload });

  it('sem token → 401', async () => {
    const resposta = await app.inject({ method: 'PUT', url: URL_TETO, payload: {} });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it.each([
    ['DONO', () => tokenDono],
    ['OPERADOR', () => tokenOperador],
  ])('%s → 403, nada gravado', async (_p, token) => {
    const resposta = await definir(token(), { tetoCentavos: TETO });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(definirTetoDeIA).not.toHaveBeenCalled();
  });

  it('MASTER grava o teto da empresa da URL e devolve o uso do mês', async () => {
    const resposta = await definir(tokenMaster, { tetoCentavos: TETO });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ ...USO, permitido: true });

    expect(definirTetoDeIA).toHaveBeenCalledWith({
      tenantId: OUTRA_EMPRESA,
      tetoCentavos: TETO,
      usuarioId: USUARIO_MASTER,
    });
  });

  it.each([[0], [null], [USO_IA.TETO_MAXIMO_CENTAVOS]])('aceita o teto %s', async (valor) => {
    const resposta = await definir(tokenMaster, { tetoCentavos: valor });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(definirTetoDeIA).toHaveBeenCalledWith(expect.objectContaining({ tetoCentavos: valor }));
  });

  it.each([
    ['negativo', { tetoCentavos: -1 }],
    ['fracionado', { tetoCentavos: CENTAVO_QUEBRADO }],
    ['texto', { tetoCentavos: '100' }],
    ['acima do INTEGER', { tetoCentavos: USO_IA.TETO_MAXIMO_CENTAVOS + 1 }],
    ['ausente', {}],
    ['campo a mais', { tetoCentavos: TETO, outro: 1 }],
  ])('teto %s → 400', async (_nome, corpo) => {
    const resposta = await definir(tokenMaster, corpo);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(definirTetoDeIA).not.toHaveBeenCalled();
  });

  it('tenantId que não é uuid → 400', async () => {
    const resposta = await definir(
      tokenMaster,
      { tetoCentavos: TETO },
      '/admin/tenants/abc/atendimento/teto-ia',
    );

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(definirTetoDeIA).not.toHaveBeenCalled();
  });

  it('empresa inexistente → 404', async () => {
    definirTetoDeIA.mockRejectedValue(erroNaoEncontrado('Empresa não encontrada.'));

    const resposta = await definir(tokenMaster, { tetoCentavos: TETO });

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(resposta.json().error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
  });
});
