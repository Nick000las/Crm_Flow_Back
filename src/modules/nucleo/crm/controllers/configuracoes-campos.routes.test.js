import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { listarConfigCnpj } from '../services/cnpj.service.js';
import { restaurarOrdemPadrao } from '../services/configuracoes-campos.service.js';
import { editarGrupo } from '../services/distribuicao.service.js';
import {
  criarNovaDefinicao,
  editarDefinicao,
  removerDefinicao,
} from '../services/field-definitions.service.js';
import { obterLayout } from '../services/layout.service.js';
import { excluirOpcao, reordenarLista } from '../services/listas.service.js';

/**
 * Testes de rota das configurações de campos, listas, layout, CNPJ e grupos de distribuição:
 * módulo, flag, papel e validação na borda. Services mockados: a regra tem teste próprio.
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

vi.mock('../services/cnpj.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarConfigCnpj: vi.fn(),
}));

vi.mock('../services/configuracoes-campos.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  restaurarOrdemPadrao: vi.fn(),
}));

vi.mock('../services/distribuicao.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  editarGrupo: vi.fn(),
}));

vi.mock('../services/field-definitions.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  criarNovaDefinicao: vi.fn(),
  editarDefinicao: vi.fn(),
  removerDefinicao: vi.fn(),
}));

vi.mock('../services/layout.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterLayout: vi.fn(),
}));

vi.mock('../services/listas.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  excluirOpcao: vi.fn(),
  reordenarLista: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ID = '00000000-0000-0000-0000-0000000000a1';
const CAMPO = { label: 'Plano', tipo: 'texto', obrigatorio: false };
const GRUPO = { nome: 'Vendas', membros: [ID] };
const FEATURES = ['crm.cnpj', 'crm.distribuicao', 'crm.layout', 'crm.listas'];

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
  listarConfigCnpj.mockResolvedValue({ ok: true });
  restaurarOrdemPadrao.mockResolvedValue({ ok: true });
  editarGrupo.mockResolvedValue({ ok: true });
  criarNovaDefinicao.mockResolvedValue({ ok: true });
  editarDefinicao.mockResolvedValue({ ok: true });
  removerDefinicao.mockResolvedValue({ ok: true });
  obterLayout.mockResolvedValue({ ok: true });
  excluirOpcao.mockResolvedValue({ ok: true });
  reordenarLista.mockResolvedValue({ ok: true });
});

const chamar = (method, url, { token = tokenDono, payload } = {}) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

const esperarErro = (resposta, status, codigo) => {
  expect(resposta.statusCode).toBe(status);
  expect(resposta.json().error.code).toBe(codigo);
};

const ESCRITAS = [
  ['POST', '/crm/configuracoes/campos/ordem/padrao'],
  ['PUT', `/crm/configuracoes/distribuicao/grupos/${ID}`, GRUPO],
  ['PUT', '/crm/configuracoes/listas/tag/ordem', { ids: [ID] }],
  ['DELETE', `/crm/configuracoes/listas/tag/${ID}`],
  ['POST', '/crm/field-definitions', { ...CAMPO, ordem: 1 }],
  ['PUT', `/crm/field-definitions/${ID}`, CAMPO],
  ['DELETE', `/crm/field-definitions/${ID}`],
];

const LEITURAS = [
  ['GET', '/crm/configuracoes/cnpj'],
  ['GET', '/crm/layout'],
];

const ROTAS = [...ESCRITAS, ...LEITURAS];

const COM_FLAG = [
  ['crm.distribuicao', ...ESCRITAS[1]],
  ['crm.listas', ...ESCRITAS[2]],
  ['crm.listas', ...ESCRITAS[3]],
  ['crm.cnpj', ...LEITURAS[0]],
  ['crm.layout', ...LEITURAS[1]],
];

const SERVICES = [
  listarConfigCnpj,
  restaurarOrdemPadrao,
  editarGrupo,
  criarNovaDefinicao,
  editarDefinicao,
  removerDefinicao,
  obterLayout,
  excluirOpcao,
  reordenarLista,
];

const nadaChamado = () => SERVICES.forEach((service) => expect(service).not.toHaveBeenCalled());

describe('configurações diversas: acesso', () => {
  it.each(ROTAS)('tenant sem o módulo CRM em %s %s → 403', async (method, url, payload) => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await chamar(method, url, { payload });

    esperarErro(resposta, HTTP_STATUS.FORBIDDEN, ERROR_CODES.MODULE_NOT_ENABLED);
  });

  it.each(ROTAS)('sem token em %s %s → 401', async (method, url) => {
    const resposta = await app.inject({ method, url });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it.each(COM_FLAG)('sem a flag %s em %s %s → 403', async (flag, method, url, payload) => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await chamar(method, url, { payload });

    esperarErro(resposta, HTTP_STATUS.FORBIDDEN, ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(resposta.json().error.details.featureKey).toBe(flag);
    nadaChamado();
  });

  it.each(ESCRITAS)('OPERADOR em %s %s → 403', async (method, url, payload) => {
    const resposta = await chamar(method, url, { token: tokenOperador, payload });

    esperarErro(resposta, HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN);
    nadaChamado();
  });

  it.each(LEITURAS)('OPERADOR lê %s %s', async (method, url) => {
    const resposta = await chamar(method, url, { token: tokenOperador });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  });
});

describe('configurações diversas: sucesso', () => {
  it.each([
    ['POST', '/crm/configuracoes/campos/ordem/padrao', undefined, 'OK', restaurarOrdemPadrao, []],
    ['PUT', `/crm/configuracoes/distribuicao/grupos/${ID}`, GRUPO, 'OK', editarGrupo, [ID, GRUPO]],
    [
      'PUT',
      '/crm/configuracoes/listas/tag/ordem',
      { ids: [ID] },
      'OK',
      reordenarLista,
      ['tag', [ID]],
    ],
    ['DELETE', `/crm/configuracoes/listas/tag/${ID}`, undefined, 'OK', excluirOpcao, ['tag', ID]],
    [
      'POST',
      '/crm/field-definitions',
      { ...CAMPO, ordem: 1 },
      'CREATED',
      criarNovaDefinicao,
      [{ ...CAMPO, ordem: 1 }],
    ],
    ['PUT', `/crm/field-definitions/${ID}`, CAMPO, 'OK', editarDefinicao, [ID, CAMPO]],
    ['DELETE', `/crm/field-definitions/${ID}`, undefined, 'OK', removerDefinicao, [ID]],
    ['GET', '/crm/configuracoes/cnpj', undefined, 'OK', listarConfigCnpj, []],
    ['GET', '/crm/layout', undefined, 'OK', obterLayout, ['u-dono', { papel: 'DONO' }]],
  ])('%s %s', async (method, url, payload, status, service, args) => {
    const resposta = await chamar(method, url, { payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS[status]);
    expect(service).toHaveBeenCalledWith(TENANT, ...args);
  });

  it('MASTER também escreve', async () => {
    const resposta = await chamar('DELETE', `/crm/field-definitions/${ID}`, {
      token: tokenMaster,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  });
});

describe('configurações diversas: validação', () => {
  it.each([
    ['grupo sem nome', 'PUT', `/crm/configuracoes/distribuicao/grupos/${ID}`, { membros: [] }],
    ['grupo com id inválido', 'PUT', '/crm/configuracoes/distribuicao/grupos/x', GRUPO],
    ['lista desconhecida', 'PUT', '/crm/configuracoes/listas/x/ordem', { ids: [ID] }],
    ['ordem vazia', 'PUT', '/crm/configuracoes/listas/tag/ordem', { ids: [] }],
    ['opção com id inválido', 'DELETE', '/crm/configuracoes/listas/tag/x'],
    ['campo sem ordem', 'POST', '/crm/field-definitions', CAMPO],
    ['campo de tipo inválido', 'PUT', `/crm/field-definitions/${ID}`, { ...CAMPO, tipo: 'x' }],
    ['editar campo com id inválido', 'PUT', '/crm/field-definitions/x', CAMPO],
    ['excluir campo com id inválido', 'DELETE', '/crm/field-definitions/x'],
  ])('%s → 400', async (_, method, url, payload) => {
    const resposta = await chamar(method, url, { payload });

    esperarErro(resposta, HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
    nadaChamado();
  });

  it('POST de campo descarta o tenantId do corpo', async () => {
    await chamar('POST', '/crm/field-definitions', {
      payload: { ...CAMPO, ordem: 1, tenantId: ID },
    });

    expect(criarNovaDefinicao).toHaveBeenCalledWith(TENANT, { ...CAMPO, ordem: 1 });
  });
});
