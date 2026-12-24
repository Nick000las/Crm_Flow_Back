import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { moverNegociosDaEtapa } from '../services/mover-negocios.service.js';
import {
  atualizarPipeline,
  atualizarStatus,
  criarPipeline,
  criarStatus,
  duplicarPipeline,
  excluirPipeline,
  excluirStatus,
  listarModelosDeFunil,
  listarPipelines,
  reordenarStatus,
} from '../services/pipelines.service.js';

/**
 * Testes de rota de Configurações → Pipelines (M2.5, F6): módulo, papel e validação na borda.
 * Não há feature flag. Service mockado: a regra de negócio tem teste próprio.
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

vi.mock('../services/mover-negocios.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  moverNegociosDaEtapa: vi.fn(),
}));

vi.mock('../services/pipelines.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  atualizarPipeline: vi.fn(),
  atualizarStatus: vi.fn(),
  criarPipeline: vi.fn(),
  criarStatus: vi.fn(),
  duplicarPipeline: vi.fn(),
  excluirPipeline: vi.fn(),
  excluirStatus: vi.fn(),
  listarModelosDeFunil: vi.fn(),
  listarPipelines: vi.fn(),
  reordenarStatus: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const FUNIL = '00000000-0000-0000-0000-0000000000a1';
const ETAPA = '00000000-0000-0000-0000-0000000000b1';
const DESTINO = '00000000-0000-0000-0000-0000000000b2';
const BASE = '/crm/configuracoes/pipelines';
const UM = `${BASE}/${FUNIL}`;
const UMA_ETAPA = `${UM}/status/${ETAPA}`;
const FEATURES = [];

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
  atualizarPipeline.mockResolvedValue({ ok: true });
  atualizarStatus.mockResolvedValue({ ok: true });
  criarPipeline.mockResolvedValue({ ok: true });
  criarStatus.mockResolvedValue({ ok: true });
  duplicarPipeline.mockResolvedValue({ ok: true });
  excluirPipeline.mockResolvedValue({ ok: true });
  excluirStatus.mockResolvedValue({ ok: true });
  listarModelosDeFunil.mockResolvedValue({ ok: true });
  listarPipelines.mockResolvedValue({ ok: true });
  reordenarStatus.mockResolvedValue({ ok: true });
  moverNegociosDaEtapa.mockResolvedValue({ ok: true });
});

const chamar = (method, url, { token = tokenDono, payload } = {}) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

const esperarErro = (resposta, status, codigo) => {
  expect(resposta.statusCode).toBe(status);
  expect(resposta.json().error.code).toBe(codigo);
};

const LEITURAS = [
  ['GET', `${BASE}/modelos`],
  ['GET', BASE],
];

const ESCRITAS = [
  ['POST', BASE, { nome: 'Recompra', tipo: 'sales' }],
  ['PUT', UM, { ativo: false }],
  ['POST', `${UM}/duplicar`],
  ['DELETE', UM],
  ['POST', `${UM}/status`, { label: 'Proposta' }],
  ['PUT', `${UM}/status/ordem`, { ids: [ETAPA] }],
  ['PUT', UMA_ETAPA, { label: 'Proposta' }],
  ['POST', `${UMA_ETAPA}/mover-negocios`, { destinoOpcaoId: DESTINO }],
  ['DELETE', UMA_ETAPA],
];

const ROTAS = [...LEITURAS, ...ESCRITAS];

const SERVICES = [
  atualizarPipeline,
  atualizarStatus,
  criarPipeline,
  criarStatus,
  duplicarPipeline,
  excluirPipeline,
  excluirStatus,
  listarModelosDeFunil,
  listarPipelines,
  reordenarStatus,
  moverNegociosDaEtapa,
];

const nadaChamado = () => SERVICES.forEach((service) => expect(service).not.toHaveBeenCalled());

describe('configurações de pipelines: acesso', () => {
  it.each(ROTAS)('tenant sem o módulo CRM em %s %s → 403', async (method, url, payload) => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await chamar(method, url, { payload });

    esperarErro(resposta, HTTP_STATUS.FORBIDDEN, ERROR_CODES.MODULE_NOT_ENABLED);
  });

  it.each(ROTAS)('sem token em %s %s → 401', async (method, url) => {
    const resposta = await app.inject({ method, url });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it.each(ESCRITAS)('OPERADOR em %s %s → 403', async (method, url, payload) => {
    const resposta = await chamar(method, url, { token: tokenOperador, payload });

    esperarErro(resposta, HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN);
    nadaChamado();
  });

  it('OPERADOR lê os funis e os modelos; o papel vai para a lista', async () => {
    for (const [method, url] of LEITURAS) {
      const resposta = await chamar(method, url, { token: tokenOperador });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    }

    expect(listarModelosDeFunil).toHaveBeenCalledWith(TENANT);
    expect(listarPipelines).toHaveBeenCalledWith(TENANT, { papel: 'OPERADOR' });
  });
});

describe('configurações de pipelines: sucesso', () => {
  it.each([
    [
      'POST',
      BASE,
      { nome: 'Recompra', tipo: 'sales' },
      'CREATED',
      criarPipeline,
      [{ nome: 'Recompra', tipo: 'sales' }],
    ],
    [
      'PUT',
      UM,
      { ativo: false },
      'OK',
      atualizarPipeline,
      [FUNIL, { ativo: false }, { usuarioId: 'u-dono', papel: 'DONO' }],
    ],
    ['POST', `${UM}/duplicar`, undefined, 'CREATED', duplicarPipeline, [FUNIL]],
    ['DELETE', UM, undefined, 'OK', excluirPipeline, [FUNIL]],
    [
      'POST',
      `${UM}/status`,
      { label: 'Proposta' },
      'CREATED',
      criarStatus,
      [FUNIL, { label: 'Proposta' }],
    ],
    [
      'PUT',
      `${UM}/status/ordem`,
      { ids: [DESTINO, ETAPA] },
      'OK',
      reordenarStatus,
      [FUNIL, [DESTINO, ETAPA]],
    ],
    [
      'PUT',
      UMA_ETAPA,
      { textoPublico: '' },
      'OK',
      atualizarStatus,
      [FUNIL, ETAPA, { textoPublico: null }],
    ],
    ['DELETE', UMA_ETAPA, undefined, 'OK', excluirStatus, [FUNIL, ETAPA]],
    [
      'POST',
      `${UMA_ETAPA}/mover-negocios`,
      { destinoOpcaoId: DESTINO, campos: { motivoPerda: 'Preço' } },
      'OK',
      moverNegociosDaEtapa,
      [
        {
          pipelineId: FUNIL,
          opcaoId: ETAPA,
          destinoOpcaoId: DESTINO,
          campos: { motivoPerda: 'Preço' },
        },
        'u-dono',
        { papel: 'DONO' },
      ],
    ],
  ])('%s %s', async (method, url, payload, status, service, args) => {
    const resposta = await chamar(method, url, { payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS[status]);
    expect(service).toHaveBeenCalledWith(TENANT, ...args);
  });

  it('MASTER também escreve', async () => {
    const resposta = await chamar('DELETE', UM, { token: tokenMaster });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  });
});

describe('configurações de pipelines: validação', () => {
  it.each([
    ['criar sem modelo nem tipo', 'POST', BASE, { nome: 'A' }],
    ['criar com modelo e tipo', 'POST', BASE, { nome: 'A', tipo: 'sales', modeloId: 'm' }],
    ['editar vazio', 'PUT', UM, {}],
    ['editar com tenantId', 'PUT', UM, { ativo: true, tenantId: TENANT }],
    ['duplicar id inválido', 'POST', `${BASE}/x/duplicar`],
    ['excluir id inválido', 'DELETE', `${BASE}/x`],
    ['etapa sem nome', 'POST', `${UM}/status`, {}],
    ['ordem vazia', 'PUT', `${UM}/status/ordem`, { ids: [] }],
    ['editar etapa vazio', 'PUT', UMA_ETAPA, {}],
    ['excluir etapa inválida', 'DELETE', `${UM}/status/x`],
    ['mover sem destino', 'POST', `${UMA_ETAPA}/mover-negocios`, {}],
  ])('%s → 400', async (_, method, url, payload) => {
    const resposta = await chamar(method, url, { payload });

    esperarErro(resposta, HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR);
    nadaChamado();
  });
});
