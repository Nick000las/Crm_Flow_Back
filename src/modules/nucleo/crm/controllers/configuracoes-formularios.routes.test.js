import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  criarFormulario,
  editarFormulario,
  listarCamposElegiveis,
  listarFormularios,
  obterFormulario,
  obterVersao,
  publicarFormulario,
} from '../services/formularios.service.js';

/**
 * Testes de rota de Configurações → Formulários (FM1): módulo, flag, papel e validação na
 * borda. Service mockado: a regra de negócio tem teste próprio.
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

vi.mock('../services/formularios.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarFormularios: vi.fn(),
  listarCamposElegiveis: vi.fn(),
  criarFormulario: vi.fn(),
  obterFormulario: vi.fn(),
  editarFormulario: vi.fn(),
  publicarFormulario: vi.fn(),
  obterVersao: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const FORM = '00000000-0000-0000-0000-0000000000a1';
const VERSAO = '00000000-0000-0000-0000-0000000000b1';
const BASE = '/crm/configuracoes/formularios';
const FEATURES = ['crm.formularios'];

let app;
let tokenDono;
let tokenMaster;
let tokenOperador;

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
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);
  findManyFeatures.mockResolvedValue(FEATURES.map((featureKey) => ({ featureKey })));
  listarFormularios.mockResolvedValue({ ok: true });
  listarCamposElegiveis.mockResolvedValue({ ok: true });
  criarFormulario.mockResolvedValue({ ok: true });
  obterFormulario.mockResolvedValue({ ok: true });
  editarFormulario.mockResolvedValue({ ok: true });
  publicarFormulario.mockResolvedValue({ ok: true });
  obterVersao.mockResolvedValue({ ok: true });
});

const chamar = (method, url, { token = tokenDono, payload } = {}) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

const esperarErro = (resposta, status, codigo) => {
  expect(resposta.statusCode).toBe(status);
  expect(resposta.json().error.code).toBe(codigo);
};

const ROTAS = [
  ['GET', BASE],
  ['GET', `${BASE}/campos-elegiveis`],
  ['POST', BASE, { nome: 'Anamnese' }],
  ['GET', `${BASE}/${FORM}`],
  ['PUT', `${BASE}/${FORM}`, { ativo: false }],
  ['POST', `${BASE}/${FORM}/publicar`],
  ['GET', `${BASE}/${FORM}/versoes/${VERSAO}`],
];

const SERVICES = [
  listarFormularios,
  listarCamposElegiveis,
  criarFormulario,
  obterFormulario,
  editarFormulario,
  publicarFormulario,
  obterVersao,
];

const nadaChamado = () => SERVICES.forEach((service) => expect(service).not.toHaveBeenCalled());

describe('configurações de formulários: acesso', () => {
  it.each(ROTAS)('tenant sem o módulo CRM em %s %s → 403', async (method, url, payload) => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await chamar(method, url, { payload });

    esperarErro(resposta, HTTP_STATUS.FORBIDDEN, ERROR_CODES.MODULE_NOT_ENABLED);
  });

  it.each(ROTAS)('sem token em %s %s → 401', async (method, url) => {
    const resposta = await app.inject({ method, url });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it.each(ROTAS)('sem a flag em %s %s → 403', async (method, url, payload) => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await chamar(method, url, { payload });

    esperarErro(resposta, HTTP_STATUS.FORBIDDEN, ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(resposta.json().error.details.featureKey).toBe('crm.formularios');
    nadaChamado();
  });

  it.each(ROTAS)('OPERADOR em %s %s → 403', async (method, url, payload) => {
    const resposta = await chamar(method, url, { token: tokenOperador, payload });

    esperarErro(resposta, HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN);
    nadaChamado();
  });
});

describe('configurações de formulários: sucesso', () => {
  it.each([
    ['lista', BASE, listarFormularios, []],
    ['campos elegíveis', `${BASE}/campos-elegiveis`, listarCamposElegiveis, []],
    ['um formulário', `${BASE}/${FORM}`, obterFormulario, [FORM]],
    ['uma versão', `${BASE}/${FORM}/versoes/${VERSAO}`, obterVersao, [FORM, VERSAO]],
  ])('GET %s, para DONO e MASTER', async (_, url, service, args) => {
    for (const token of [tokenDono, tokenMaster]) {
      const resposta = await chamar('GET', url, { token });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    }

    expect(service).toHaveBeenCalledWith(TENANT, ...args);
  });

  it('POST cria → 201', async () => {
    const resposta = await chamar('POST', BASE, { payload: { nome: ' Anamnese ' } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(criarFormulario).toHaveBeenCalledWith(TENANT, { nome: 'Anamnese' });
  });

  it('PUT edita o rascunho → 200', async () => {
    const payload = { rascunho: { secoes: [] } };

    const resposta = await chamar('PUT', `${BASE}/${FORM}`, { payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(editarFormulario).toHaveBeenCalledWith(TENANT, FORM, payload);
  });

  it('POST publicar → 201, com o usuário do token', async () => {
    const resposta = await chamar('POST', `${BASE}/${FORM}/publicar`);

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(publicarFormulario).toHaveBeenCalledWith(TENANT, FORM, 'u-dono');
  });
});

describe('configurações de formulários: validação', () => {
  it.each([
    ['POST sem nome', 'POST', BASE, {}],
    ['POST com tenantId no corpo', 'POST', BASE, { nome: 'A', tenantId: TENANT }],
    ['POST com validade zero', 'POST', BASE, { nome: 'A', validadeDias: 0 }],
    ['PUT vazio', 'PUT', `${BASE}/${FORM}`, {}],
    ['PUT com rascunho sem seções', 'PUT', `${BASE}/${FORM}`, { rascunho: {} }],
    ['GET com id inválido', 'GET', `${BASE}/x`],
    ['PUT com id inválido', 'PUT', `${BASE}/x`, { ativo: true }],
    ['publicar com id inválido', 'POST', `${BASE}/x/publicar`],
    ['versão com id inválido', 'GET', `${BASE}/${FORM}/versoes/x`],
  ])('%s → 400', async (_, method, url, payload) => {
    const resposta = await chamar(method, url, { payload });

    esperarErro(resposta, HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
    nadaChamado();
  });
});
