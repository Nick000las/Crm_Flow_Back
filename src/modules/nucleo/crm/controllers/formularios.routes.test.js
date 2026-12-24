/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { CRM_FEATURES } from '../constants.js';
import * as alertas from '../services/formulario-alertas.service.js';
import * as links from '../services/formulario-links.service.js';
import * as respostas from '../services/formulario-respostas.service.js';
import * as visibilidade from '../services/visibilidade-pipeline.service.js';

/**
 * Rotas de formulários na ficha (FM2, FM4, FM5): flag, validação, visibilidade da pessoa e o que
 * chega ao service. Abertas a qualquer papel. Services mockados.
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

vi.mock('../services/formulario-links.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  criarLinkDoFormulario: vi.fn(),
  listarFormulariosDisponiveis: vi.fn(),
  listarLinksDaPessoa: vi.fn(),
  revogarLink: vi.fn(),
}));

vi.mock('../services/formulario-respostas.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarRespostasDaPessoa: vi.fn(),
  obterResposta: vi.fn(),
}));

vi.mock('../services/formulario-alertas.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarAlertasDaPessoa: vi.fn(),
  marcarVisto: vi.fn(),
}));

vi.mock('../services/visibilidade-pipeline.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  garantirPessoaVisivel: vi.fn(),
  garantirOportunidadeVisivel: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ID = '00000000-0000-0000-0000-0000000000a1';
const OUTRO = '00000000-0000-0000-0000-0000000000b1';
const BASE = `/crm/leads/${ID}/formularios`;

let app;
let tokenDono;
let tokenOperador;

const pedir = (method, url, payload, token = tokenDono) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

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
  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-op', role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyFeatures.mockResolvedValue([{ featureKey: CRM_FEATURES.FORMULARIOS }]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);

  for (const modulo of [links, respostas, alertas, visibilidade]) {
    for (const funcao of Object.values(modulo).filter((item) => vi.isMockFunction(item))) {
      funcao.mockReset();
      funcao.mockResolvedValue({ id: ID });
    }
  }
});

const DA_FICHA = [
  ['GET', BASE, undefined, () => links.listarLinksDaPessoa],
  ['POST', `${BASE}/${OUTRO}/link`, {}, () => links.criarLinkDoFormulario],
  ['POST', `${BASE}/links/${OUTRO}/revogar`, undefined, () => links.revogarLink],
  ['GET', `${BASE}/respostas`, undefined, () => respostas.listarRespostasDaPessoa],
  ['GET', `${BASE}/respostas/${OUTRO}`, undefined, () => respostas.obterResposta],
  ['GET', `${BASE}/alertas`, undefined, () => alertas.listarAlertasDaPessoa],
  ['POST', `${BASE}/alertas/${OUTRO}/visto`, undefined, () => alertas.marcarVisto],
];

const DISPONIVEIS = [
  'GET',
  '/crm/formularios/disponiveis',
  undefined,
  () => links.listarFormulariosDisponiveis,
];

describe.each([DISPONIVEIS, ...DA_FICHA])('%s %s: acesso', (method, url, payload, servico) => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method, url, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(servico()).not.toHaveBeenCalled();
  });

  it('sem o módulo CRM → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
    expect(servico()).not.toHaveBeenCalled();
  });

  it('sem a flag → 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(servico()).not.toHaveBeenCalled();
  });
});

describe('formulários na ficha: sucesso (OPERADOR)', () => {
  const como = (method, url, payload) => pedir(method, url, payload, tokenOperador);

  it('lista disponíveis, links, respostas e uma resposta', async () => {
    const chamadas = [
      await como('GET', '/crm/formularios/disponiveis'),
      await como('GET', BASE),
      await como('GET', `${BASE}/respostas`),
      await como('GET', `${BASE}/respostas/${OUTRO}`),
    ];

    expect(chamadas.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    expect(links.listarFormulariosDisponiveis).toHaveBeenCalledWith(TENANT);
    expect(links.listarLinksDaPessoa).toHaveBeenCalledWith(TENANT, ID);
    expect(respostas.listarRespostasDaPessoa).toHaveBeenCalledWith(TENANT, ID);
    expect(respostas.obterResposta).toHaveBeenCalledWith(TENANT, ID, OUTRO, 'OPERADOR');
  });

  it.each([
    [true, HTTP_STATUS.CREATED],
    [false, HTTP_STATUS.OK],
  ])('cria o link (criado=%s → %i)', async (criado, status) => {
    links.criarLinkDoFormulario.mockResolvedValue({ criado });

    const resposta = await como('POST', `${BASE}/${OUTRO}/link`, { oportunidadeId: ID });

    expect(resposta.statusCode).toBe(status);

    expect(links.criarLinkDoFormulario).toHaveBeenCalledWith(TENANT, ID, OUTRO, {
      oportunidadeId: ID,
      usuarioId: 'u-op',
    });
  });

  it('revoga o link', async () => {
    const resposta = await como('POST', `${BASE}/links/${OUTRO}/revogar`);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(links.revogarLink).toHaveBeenCalledWith(TENANT, ID, OUTRO);
  });

  it('lista os alertas (todos=true) e marca como visto', async () => {
    const lista = await como('GET', `${BASE}/alertas?todos=true`);
    const visto = await como('POST', `${BASE}/alertas/${OUTRO}/visto`);

    expect(lista.statusCode).toBe(HTTP_STATUS.OK);
    expect(visto.statusCode).toBe(HTTP_STATUS.OK);

    expect(alertas.listarAlertasDaPessoa).toHaveBeenCalledWith(
      TENANT,
      ID,
      { userId: 'u-op', role: 'OPERADOR' },
      { todos: true },
    );

    expect(alertas.marcarVisto).toHaveBeenCalledWith(TENANT, ID, OUTRO, 'u-op');
  });
});

describe('visibilidade por funil', () => {
  it.each(DA_FICHA)(
    '%s %s: oculto → 404 e o service não roda',
    async (method, url, payload, servico) => {
      const oculto = erroNaoEncontrado('oculto');

      visibilidade.garantirPessoaVisivel.mockRejectedValue(oculto);
      visibilidade.garantirOportunidadeVisivel.mockRejectedValue(oculto);

      const resposta = await pedir(method, url, payload, tokenOperador);

      expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
      expect(servico()).not.toHaveBeenCalled();
    },
  );
});

describe('validação na borda', () => {
  it.each([
    ['GET', '/crm/leads/abc/formularios'],
    ['POST', `${BASE}/abc/link`, {}],
    ['POST', `${BASE}/${OUTRO}/link`, { tenantId: OUTRO }],
    ['POST', `${BASE}/links/abc/revogar`],
    ['GET', '/crm/leads/abc/formularios/respostas'],
    ['GET', `${BASE}/respostas/abc`],
    ['GET', `${BASE}/alertas?todos=talvez`],
    ['POST', `${BASE}/alertas/abc/visto`],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
