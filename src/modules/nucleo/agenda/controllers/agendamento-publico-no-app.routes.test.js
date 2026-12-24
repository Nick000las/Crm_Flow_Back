/* eslint-disable no-magic-numbers -- códigos HTTP literais nos casos */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { loadEnv } from '#core/config/env.js';
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import * as publico from '../services/agendamento-publico.service.js';
import * as espera from '../services/lista-de-espera-pelo-link.service.js';

/**
 * As rotas sem login do link montadas no app inteiro, sob `/public`. Os limites de pedidos ficam
 * em `agendamento-publico.routes.test.js`; flag e módulo são conferidos pelo service (404).
 */
vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('../services/agendamento-publico.service.js', () => ({
  abrirAgendamentoPublico: vi.fn(),
  horariosDoLinkPublico: vi.fn(),
  reservarPeloLink: vi.fn(),
}));

vi.mock('../services/lista-de-espera-pelo-link.service.js', () => ({
  entrarNaEsperaPeloLink: vi.fn(),
  listaDeEsperaDaPagina: vi.fn(),
}));

const TOKEN = 'a'.repeat(43);
const BASE = `/public/agendar/${TOKEN}`;

const contato = () => ({
  servicoId: randomUUID(),
  nome: 'Cliente',
  telefone: '(11) 98888-7777',
  aceite: true,
  chave: randomUUID(),
});

const ROTAS = [
  ['GET', () => BASE, () => undefined, () => publico.abrirAgendamentoPublico, HTTP_STATUS.OK],
  [
    'GET',
    () => `${BASE}/horarios?servicoId=${randomUUID()}&de=2030-01-10`,
    () => undefined,
    () => publico.horariosDoLinkPublico,
    HTTP_STATUS.OK,
  ],
  [
    'POST',
    () => `${BASE}/reservas`,
    () => ({ ...contato(), recursoId: randomUUID(), inicio: '2030-01-10T15:00:00Z' }),
    () => publico.reservarPeloLink,
    HTTP_STATUS.CREATED,
  ],
  [
    'POST',
    () => `${BASE}/lista-de-espera`,
    () => ({ ...contato(), dataDe: '2030-01-10', dataAte: '2030-01-11', periodo: 'qualquer' }),
    () => espera.entrarNaEsperaPeloLink,
    HTTP_STATUS.CREATED,
  ],
];

let app;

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

beforeEach(() => vi.clearAllMocks());

describe.each(ROTAS)('%s público (%#)', (method, url, payload, service, sucesso) => {
  const chamar = () => app.inject({ method, url: url(), payload: payload() });

  it('responde sem login', async () => {
    service().mockResolvedValue({ linkId: 'l', resposta: { fuso: 'America/Sao_Paulo' } });

    const resposta = await chamar();

    expect(resposta.statusCode).toBe(sucesso);
    expect(service().mock.calls[0][0]).toBe(TOKEN);
  });

  it('link que não abre → 404', async () => {
    service().mockRejectedValue(erroNaoEncontrado('Link não encontrado'));

    expect((await chamar()).statusCode).toBe(HTTP_STATUS.NOT_FOUND);
  });
});

describe('entrada inválida → 400', () => {
  it.each([
    ['GET', `${BASE}/horarios?servicoId=abc&de=2030-02-30`, undefined],
    ['POST', `${BASE}/reservas`, {}],
    ['POST', `${BASE}/lista-de-espera`, {}],
  ])('%s %s', async (method, url, payload) => {
    const resposta = await app.inject({ method, url, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(publico.reservarPeloLink).not.toHaveBeenCalled();
    expect(espera.entrarNaEsperaPeloLink).not.toHaveBeenCalled();
  });
});
