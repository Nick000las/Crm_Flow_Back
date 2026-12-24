import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import * as google from '../google/services/conexao.service.js';
import * as espera from '../services/lista-de-espera.service.js';
import * as reservas from '../services/reservas-da-equipe.service.js';

/** Rotas do Google, da lista de espera e das reservas do negócio, com os services simulados. */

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

vi.mock('../google/services/conexao.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarCalendarios: vi.fn(),
  desconectar: vi.fn(),
  vincularCalendario: vi.fn(),
  desvincularCalendario: vi.fn(),
  reprocessarSincronizacoes: vi.fn(),
  concluirConexao: vi.fn(),
}));

vi.mock('../services/lista-de-espera.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarListaDeEspera: vi.fn(),
  removerDaListaDeEspera: vi.fn(),
}));

vi.mock('../services/reservas-da-equipe.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarReservasDaOportunidade: vi.fn(),
  listarReservasDaPessoa: vi.fn(),
  agendarPelaEquipe: vi.fn(),
  cancelarPelaEquipe: vi.fn(),
  remarcarPelaEquipe: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const USUARIO = '00000000-0000-0000-0000-0000000000a1';
const ID = '00000000-0000-0000-0000-0000000000b1';

let app;

const comPapel = (role) => ({
  authorization: `Bearer ${signAccessToken(app, { tenantId: TENANT, userId: USUARIO, role })}`,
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

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyModulos.mockResolvedValue([{ moduleKey: 'agenda' }]);
  findManyFeatures.mockResolvedValue([{ featureKey: 'agenda.base' }]);
});

/** método, URL, payload, service, papel barrado (o BOT, quando a leitura é de todos). */
const ROTAS = [
  ['GET', '/agenda/google/calendarios', undefined, () => google.listarCalendarios, 'BOT'],
  ['DELETE', '/agenda/google/conexao', undefined, () => google.desconectar, 'BOT'],
  [
    'PUT',
    `/agenda/google/vinculos/${ID}`,
    { calendarioId: 'agenda@exemplo.com' },
    () => google.vincularCalendario,
    'BOT',
  ],
  ['DELETE', `/agenda/google/vinculos/${ID}`, undefined, () => google.desvincularCalendario, 'BOT'],
  [
    'POST',
    '/agenda/google/sincronizacao/reprocessar',
    undefined,
    () => google.reprocessarSincronizacoes,
    'BOT',
  ],
  ['GET', '/agenda/lista-de-espera', undefined, () => espera.listarListaDeEspera, null],
  [
    'POST',
    `/agenda/lista-de-espera/${ID}/remover`,
    undefined,
    () => espera.removerDaListaDeEspera,
    'BOT',
  ],
  [
    'GET',
    `/agenda/oportunidades/${ID}/reservas`,
    undefined,
    () => reservas.listarReservasDaOportunidade,
    null,
  ],
];

describe.each(ROTAS)('%s %s', (method, url, payload, service, barrado) => {
  const chamar = (role) => app.inject({ method, url, payload, headers: comPapel(role) });

  it('200 com o tenant do token', async () => {
    service().mockResolvedValue({ ok: true });

    const resposta = await chamar('OPERADOR');

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ ok: true });
    expect(JSON.stringify(service().mock.calls[0])).toContain(TENANT);
  });

  it.runIf(barrado)('papel negado', async () => {
    const resposta = await chamar(barrado);

    expect([HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.FORBIDDEN]).toContain(resposta.statusCode);
    expect(service()).not.toHaveBeenCalled();
  });

  it('flag desligada → 403', async () => {
    findManyFeatures.mockResolvedValue([]);

    expect((await chamar('DONO')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(service()).not.toHaveBeenCalled();
  });

  it('módulo desligado → 403', async () => {
    findManyModulos.mockResolvedValue([]);

    expect((await chamar('DONO')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(service()).not.toHaveBeenCalled();
  });
});

describe('entrada inválida → 400', () => {
  it.each([
    ['PUT', '/agenda/google/vinculos/abc', { calendarioId: 'x' }],
    ['PUT', `/agenda/google/vinculos/${ID}`, { calendarioId: '  ' }],
    ['DELETE', '/agenda/google/vinculos/abc', undefined],
    ['GET', '/agenda/lista-de-espera?estado=outro', undefined],
    ['POST', '/agenda/lista-de-espera/abc/remover', undefined],
    ['GET', '/agenda/oportunidades/abc/reservas', undefined],
  ])('%s %s', async (method, url, payload) => {
    const resposta = await app.inject({ method, url, payload, headers: comPapel('DONO') });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});

describe('GET /public/agenda/google/callback', () => {
  it('sem endereço do front, responde 200 com o resultado e sem token', async () => {
    const anterior = process.env.FRONTEND_URL;

    delete process.env.FRONTEND_URL;
    google.concluirConexao.mockResolvedValue({ ok: true });

    const resposta = await app.inject({
      method: 'GET',
      url: '/public/agenda/google/callback?code=c&state=s',
    });

    if (anterior !== undefined) {
      process.env.FRONTEND_URL = anterior;
    }

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ google: 'conectado' });

    expect(google.concluirConexao).toHaveBeenCalledWith({
      codigo: 'c',
      estado: 's',
      erro: undefined,
    });
  });
});
