/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as repositorio from '../adapters/crm-form-public.repository.js';
import { CRM_FEATURES, LIMITE_POR_LINK, STATUS_LINK } from '../constants.js';
import * as schema from '../services/field-schema.service.js';
import * as respostas from '../services/formulario-respostas.service.js';

/**
 * Página pública do formulário (`/public/f/:token`, FM3/FM4), sem login: módulo e flag do tenant
 * do token, resposta 404 igual para todo motivo, validação do corpo e limite por link. O service
 * de abertura é o real, com o repository mockado; o de envio é mockado.
 */

const findManyModulos = vi.fn();
const findManyFeatures = vi.fn();
const original = vi.hoisted(() => ({}));

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(() => ({
    tenantModule: { findMany: findManyModulos },
    tenantModuleFeature: { findMany: findManyFeatures },
  })),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('../adapters/crm-form-public.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  tenantDoToken: vi.fn(),
  buscarLinkPublico: vi.fn(),
  marcarLinkAberto: vi.fn(),
}));

vi.mock('../services/field-schema.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterSchemaCampos: vi.fn(),
}));

vi.mock('../services/formulario-respostas.service.js', async (importOriginal) => {
  const real = await importOriginal();

  original.enviarResposta = real.enviarResposta;

  return { ...real, enviarResposta: vi.fn() };
});

const TENANT = '00000000-0000-0000-0000-000000000001';
const LINK = '00000000-0000-0000-0000-0000000000a1';
const RESPOSTA = '00000000-0000-0000-0000-0000000000b1';
const ENVIO = { respostas: {}, aceite: true, preenchidoPor: 'titular' };

let app;
let sequencia = 0;

/** Token novo por caso: o limite por link fica em memória entre os testes. */
function novoToken() {
  sequencia += 1;

  return `${'a'.repeat(40)}${String(sequencia).padStart(3, '0')}`;
}

const linkAtivo = (mudancas = {}) => ({
  id: LINK,
  status: STATUS_LINK.ATIVO,
  no_prazo: true,
  formulario_ativo: true,
  formulario_nome: 'Ficha',
  expira_em: '2030-01-10T00:00:00.000Z',
  introducao: null,
  termo: 'Aceito',
  secoes: [],
  campos: {},
  pessoa: { primeiro_nome: 'Ana' },
  ...mudancas,
});

const ROTAS = [
  ['GET', ''],
  ['POST', '/aberto'],
  ['POST', '/respostas', ENVIO],
];

const pedir = (method, sufixo, payload, token = novoToken()) =>
  app.inject({ method, url: `/public/f/${token}${sufixo}`, payload });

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

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);
  findManyFeatures.mockResolvedValue([{ featureKey: CRM_FEATURES.FORMULARIOS }]);
  repositorio.tenantDoToken.mockResolvedValue(TENANT);
  repositorio.buscarLinkPublico.mockResolvedValue(linkAtivo());
  repositorio.marcarLinkAberto.mockResolvedValue(true);
  schema.obterSchemaCampos.mockResolvedValue({ campos: [] });
  respostas.enviarResposta.mockResolvedValue({ linkId: LINK, respostaId: RESPOSTA });
});

describe('formulário público: sucesso, sem login', () => {
  it('abre, sem cache nem indexação', async () => {
    const resposta = await pedir('GET', '');

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data.formulario).toEqual({ nome: 'Ficha' });
    expect(resposta.json().data.pessoa).toEqual({ primeiroNome: 'Ana' });
    expect(resposta.body).not.toContain(TENANT);
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(resposta.headers['x-robots-tag']).toBe('noindex, nofollow');
  });

  it('marca como aberto', async () => {
    const resposta = await pedir('POST', '/aberto');

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ aberto: true });
    expect(repositorio.marcarLinkAberto).toHaveBeenCalledWith(TENANT, LINK);
  });

  it('envia a resposta → 201, sem devolver ids', async () => {
    const token = novoToken();
    const resposta = await pedir('POST', '/respostas', ENVIO, token);

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(resposta.json().data).toEqual({ enviado: true });

    expect(respostas.enviarResposta).toHaveBeenCalledWith(
      token,
      ENVIO,
      expect.objectContaining({ ip: expect.any(String) }),
    );
  });
});

describe.each(ROTAS)('%s /public/f/:token%s indisponível', (method, sufixo, payload) => {
  beforeEach(() => {
    respostas.enviarResposta.mockImplementation(original.enviarResposta);
  });

  it.each([
    ['módulo desligado', () => findManyModulos.mockResolvedValue([])],
    ['flag desligada', () => findManyFeatures.mockResolvedValue([])],
    ['token desconhecido', () => repositorio.tenantDoToken.mockResolvedValue(null)],
    [
      'link vencido',
      () => repositorio.buscarLinkPublico.mockResolvedValue(linkAtivo({ no_prazo: false })),
    ],
  ])('%s → 404 genérico', async (_, preparar) => {
    preparar();

    const resposta = await pedir(method, sufixo, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(resposta.json().error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
    expect(repositorio.marcarLinkAberto).not.toHaveBeenCalled();
  });

  it('token fora do formato → 404 sem consultar o banco', async () => {
    const resposta = await pedir(method, sufixo, payload, 'curto');

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(repositorio.tenantDoToken).not.toHaveBeenCalled();
  });
});

describe('formulário público: validação e limite', () => {
  it.each([
    ['sem corpo', undefined],
    ['sem aceite', { ...ENVIO, aceite: false }],
    ['responsável sem nome', { ...ENVIO, preenchidoPor: 'responsavel' }],
    ['tenantId no corpo', { ...ENVIO, tenantId: TENANT }],
  ])('POST respostas %s → 400', async (_, payload) => {
    const resposta = await pedir('POST', '/respostas', payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(respostas.enviarResposta).not.toHaveBeenCalled();
  });

  it('passou do limite do link → 429 RATE_LIMITED com Retry-After', async () => {
    const token = novoToken();

    for (let pedido = 0; pedido < LIMITE_POR_LINK.MAX; pedido += 1) {
      await pedir('GET', '', undefined, token);
    }

    const resposta = await pedir('GET', '', undefined, token);

    expect(resposta.statusCode).toBe(HTTP_STATUS.TOO_MANY_REQUESTS);
    expect(resposta.json().error.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(resposta.headers['retry-after']).toBeDefined();
  });
});
