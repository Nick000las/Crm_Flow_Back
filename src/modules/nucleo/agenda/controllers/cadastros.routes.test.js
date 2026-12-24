/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as bloqueios from '../services/bloqueios.service.js';
import * as expediente from '../services/expediente.service.js';
import * as horarios from '../services/horarios.service.js';
import * as links from '../services/links-de-agendamento.service.js';
import * as recursos from '../services/recursos.service.js';
import * as regras from '../services/regras.service.js';
import * as servicos from '../services/servicos.service.js';

/**
 * Rotas dos cadastros da agenda (serviços, recursos, bloqueios, regras, expediente, horários
 * livres e links de autoagendamento): flag, papel, validação na borda e o que chega ao service.
 * Services mockados.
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

vi.mock('../services/servicos.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  criarServico: vi.fn(),
  definirRecursosDoServico: vi.fn(),
  editarServico: vi.fn(),
  excluirServico: vi.fn(),
  listarServicos: vi.fn(),
  obterServico: vi.fn(),
}));

vi.mock('../services/recursos.service.js', () => ({
  criarRecurso: vi.fn(),
  editarRecurso: vi.fn(),
  excluirRecurso: vi.fn(),
  listarRecursos: vi.fn(),
  obterRecurso: vi.fn(),
}));

vi.mock('../services/bloqueios.service.js', () => ({
  criarBloqueio: vi.fn(),
  editarBloqueio: vi.fn(),
  excluirBloqueio: vi.fn(),
  listarBloqueios: vi.fn(),
  obterBloqueio: vi.fn(),
}));

vi.mock('../services/regras.service.js', () => ({
  definirRegraDoRecurso: vi.fn(),
  definirRegraPadrao: vi.fn(),
  listarRegras: vi.fn(),
  obterRegraEfetiva: vi.fn(),
  removerRegraDoRecursoPorId: vi.fn(),
}));

vi.mock('../services/expediente.service.js', () => ({
  definirExpediente: vi.fn(),
  obterExpediente: vi.fn(),
}));

vi.mock('../services/horarios.service.js', () => ({ listarHorariosLivres: vi.fn() }));

vi.mock('../services/links-de-agendamento.service.js', () => ({
  desligarLinkDeAgendamento: vi.fn(),
  ligarLinkDeAgendamento: vi.fn(),
  listarLinksDeAgendamento: vi.fn(),
  revogarLinkDeAgendamento: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ID = '00000000-0000-0000-0000-0000000000a1';
const OUTRO = '00000000-0000-0000-0000-0000000000b1';

const REGRA = { antecedenciaMinimaMinutos: 60, antecedenciaMaximaDias: null, limitePorDia: null };
const BLOQUEIO = {
  tipo: 'pontual',
  inicio: '2030-01-10T12:00:00Z',
  fim: '2030-01-10T13:00:00Z',
};
const INTERVALOS = [{ diaSemana: 1, inicio: '09:00', fim: '18:00' }];
const HORARIOS = `/agenda/recursos/${ID}/horarios-livres?servicoId=${OUTRO}&de=2030-01-10T00:00:00Z&ate=2030-01-11T00:00:00Z`;

// [método, url, corpo, service chamado, argumentos depois do tenant, status]
const LEITURAS = [
  ['GET', '/agenda/servicos', undefined, () => servicos.listarServicos, null],
  ['GET', `/agenda/servicos/${ID}`, undefined, () => servicos.obterServico, [ID]],
  ['GET', '/agenda/recursos', undefined, () => recursos.listarRecursos, null],
  ['GET', `/agenda/recursos/${ID}`, undefined, () => recursos.obterRecurso, [ID]],
  ['GET', '/agenda/bloqueios', undefined, () => bloqueios.listarBloqueios, null],
  ['GET', `/agenda/bloqueios/${ID}`, undefined, () => bloqueios.obterBloqueio, [ID]],
  ['GET', '/agenda/regras', undefined, () => regras.listarRegras, []],
  ['GET', `/agenda/recursos/${ID}/regras`, undefined, () => regras.obterRegraEfetiva, [ID]],
  ['GET', `/agenda/recursos/${ID}/expediente`, undefined, () => expediente.obterExpediente, [ID]],
  ['GET', HORARIOS, undefined, () => horarios.listarHorariosLivres, null],
];

const ESCRITAS = [
  [
    'POST',
    '/agenda/servicos',
    { nome: 'Corte', duracaoMinutos: 30 },
    () => servicos.criarServico,
    null,
    201,
  ],
  [
    'PATCH',
    `/agenda/servicos/${ID}`,
    { ativo: false },
    () => servicos.editarServico,
    [ID, { ativo: false }],
    200,
  ],
  ['DELETE', `/agenda/servicos/${ID}`, undefined, () => servicos.excluirServico, [ID], 200],
  [
    'PUT',
    `/agenda/servicos/${ID}/recursos`,
    { recursoIds: [OUTRO] },
    () => servicos.definirRecursosDoServico,
    [ID, [OUTRO]],
    200,
  ],
  [
    'POST',
    '/agenda/recursos',
    { tipo: 'sala', nome: 'Sala 1' },
    () => recursos.criarRecurso,
    null,
    201,
  ],
  [
    'PATCH',
    `/agenda/recursos/${ID}`,
    { ativo: false },
    () => recursos.editarRecurso,
    [ID, { ativo: false }],
    200,
  ],
  ['DELETE', `/agenda/recursos/${ID}`, undefined, () => recursos.excluirRecurso, [ID], 200],
  ['POST', '/agenda/bloqueios', BLOQUEIO, () => bloqueios.criarBloqueio, null, 201],
  [
    'PATCH',
    `/agenda/bloqueios/${ID}`,
    { motivo: 'Obra' },
    () => bloqueios.editarBloqueio,
    [ID, { motivo: 'Obra' }],
    200,
  ],
  ['DELETE', `/agenda/bloqueios/${ID}`, undefined, () => bloqueios.excluirBloqueio, [ID], 200],
  ['PUT', '/agenda/regras', REGRA, () => regras.definirRegraPadrao, [REGRA], 200],
  [
    'PUT',
    `/agenda/recursos/${ID}/regras`,
    REGRA,
    () => regras.definirRegraDoRecurso,
    [ID, REGRA],
    200,
  ],
  [
    'DELETE',
    `/agenda/recursos/${ID}/regras`,
    undefined,
    () => regras.removerRegraDoRecursoPorId,
    [ID],
    200,
  ],
  [
    'PUT',
    `/agenda/recursos/${ID}/expediente`,
    { intervalos: INTERVALOS },
    () => expediente.definirExpediente,
    [ID, [{ diaSemana: 1, inicio: 540, fim: 1080 }]],
    200,
  ],
];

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
  findManyFeatures.mockResolvedValue([{ featureKey: 'agenda.base' }]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'agenda' }]);

  for (const modulo of [servicos, recursos, bloqueios, regras, expediente, horarios, links]) {
    for (const funcao of Object.values(modulo).filter((item) => vi.isMockFunction(item))) {
      funcao.mockResolvedValue({ id: ID });
    }
  }

  links.ligarLinkDeAgendamento.mockResolvedValue({ link: { id: ID }, criado: true });
  links.desligarLinkDeAgendamento.mockResolvedValue({ link: { id: ID } });
});

describe.each([...LEITURAS, ...ESCRITAS])('%s %s', (method, url, payload, service) => {
  it('sem a flag agenda.base → 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(service()).not.toHaveBeenCalled();
  });
});

describe('cadastros da agenda: leitura', () => {
  it.each(LEITURAS)('%s %s: o OPERADOR lê, com o tenant do token', async (...caso) => {
    const [method, url, , service, args] = caso;
    const resposta = await pedir(method, url, undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(service().mock.calls[0][0]).toBe(TENANT);

    if (args) {
      expect(service().mock.calls[0].slice(1)).toEqual(args);
    }
  });
});

describe('cadastros da agenda: escrita', () => {
  it.each(ESCRITAS)('%s %s: o DONO grava', async (method, url, payload, service, args, status) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(status);
    expect(service().mock.calls[0][0]).toBe(TENANT);

    if (args) {
      expect(service().mock.calls[0].slice(1)).toEqual(args);
    }
  });

  it.each(ESCRITAS)('%s %s: OPERADOR → 403', async (method, url, payload, service) => {
    const resposta = await pedir(method, url, payload, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(service()).not.toHaveBeenCalled();
  });
});

describe('cadastros da agenda: validação na borda', () => {
  it.each([
    ['GET', '/agenda/servicos?pagina=0'],
    ['GET', '/agenda/servicos/abc'],
    ['POST', '/agenda/servicos', { duracaoMinutos: 30 }],
    ['PATCH', `/agenda/servicos/${ID}`, {}],
    ['DELETE', '/agenda/servicos/abc'],
    ['PUT', `/agenda/servicos/${ID}/recursos`, { recursoIds: ['abc'] }],
    ['GET', '/agenda/recursos?tipo=carro'],
    ['GET', '/agenda/recursos/abc'],
    ['POST', '/agenda/recursos', { tipo: 'sala', nome: 'A', tenantId: OUTRO }],
    ['PATCH', `/agenda/recursos/${ID}`, { tipo: 'sala' }],
    ['DELETE', '/agenda/recursos/abc'],
    ['GET', '/agenda/bloqueios?de=ontem'],
    ['GET', '/agenda/bloqueios/abc'],
    ['POST', '/agenda/bloqueios', { ...BLOQUEIO, fim: BLOQUEIO.inicio }],
    ['PATCH', `/agenda/bloqueios/${ID}`, {}],
    ['DELETE', '/agenda/bloqueios/abc'],
    ['PUT', '/agenda/regras', {}],
    ['GET', '/agenda/recursos/abc/regras'],
    ['PUT', `/agenda/recursos/${ID}/regras`, { ...REGRA, antecedenciaMinimaMinutos: -1 }],
    ['DELETE', '/agenda/recursos/abc/regras'],
    ['GET', '/agenda/recursos/abc/expediente'],
    [
      'PUT',
      `/agenda/recursos/${ID}/expediente`,
      { intervalos: [{ diaSemana: 7, inicio: '09:00', fim: '18:00' }] },
    ],
    ['GET', `/agenda/recursos/${ID}/horarios-livres`],
    ['POST', '/agenda/links-de-agendamento', { escopo: 'outro' }],
    ['POST', '/agenda/links-de-agendamento/abc/desligar'],
    ['DELETE', '/agenda/links-de-agendamento/abc'],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});

describe('links de autoagendamento (só DONO/MASTER, até na leitura)', () => {
  const ROTAS = [
    ['GET', '/agenda/links-de-agendamento'],
    ['POST', '/agenda/links-de-agendamento', { escopo: 'empresa' }],
    ['POST', `/agenda/links-de-agendamento/${ID}/desligar`],
    ['DELETE', `/agenda/links-de-agendamento/${ID}`],
  ];

  it.each(ROTAS)('%s %s: OPERADOR → 403', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload, tokenOperador);

    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it.each(ROTAS)('%s %s: sem a flag → 403', async (method, url, payload) => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
  });

  it('lista, liga (201 novo, 200 religado), desliga e revoga com o autor do token', async () => {
    const lista = await pedir('GET', '/agenda/links-de-agendamento');
    const novo = await pedir('POST', '/agenda/links-de-agendamento', { escopo: 'empresa' });

    links.ligarLinkDeAgendamento.mockResolvedValue({ link: { id: ID }, criado: false });

    const religado = await pedir('POST', '/agenda/links-de-agendamento', { escopo: 'empresa' });
    const desligado = await pedir('POST', `/agenda/links-de-agendamento/${ID}/desligar`);
    const revogado = await pedir('DELETE', `/agenda/links-de-agendamento/${ID}`);

    expect([lista, novo, religado, desligado, revogado].map((r) => r.statusCode)).toEqual([
      200, 201, 200, 200, 200,
    ]);

    expect(links.listarLinksDeAgendamento).toHaveBeenCalledWith(TENANT);

    expect(links.ligarLinkDeAgendamento).toHaveBeenCalledWith(
      TENANT,
      { escopo: 'empresa' },
      'u-dono',
    );

    expect(links.desligarLinkDeAgendamento).toHaveBeenCalledWith(TENANT, ID);
    expect(links.revogarLinkDeAgendamento).toHaveBeenCalledWith(TENANT, ID, 'u-dono');
  });
});
