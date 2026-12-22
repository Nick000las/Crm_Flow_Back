/* eslint-disable no-magic-numbers -- cargas, limites e tamanhos de fixture */
/**
 * @file Testes de rota de equipes, presença e roteamento (S3-C01 a S3-C03): papel de cada rota,
 * corpos estritos e hostis e a delegação ao service.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarRoteamento } from '../registro.js';
import {
  apagarFilaDoTenant,
  atualizarFilaDoTenant,
  criarFilaDoTenant,
  definirLimiteDoAtendente,
  definirMinhaPresenca,
  definirRoteamento,
  listarFilasDoInbox,
  obterMinhaPresenca,
  obterPainelDoRoteamento,
} from '../services/equipes.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/equipes.service.js', () => ({
  apagarFilaDoTenant: vi.fn(),
  atualizarFilaDoTenant: vi.fn(),
  criarFilaDoTenant: vi.fn(),
  definirLimiteDoAtendente: vi.fn(),
  definirMinhaPresenca: vi.fn(),
  definirRoteamento: vi.fn(),
  listarFilasDoInbox: vi.fn(),
  obterMinhaPresenca: vi.fn(),
  obterPainelDoRoteamento: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const FILA = '00000000-0000-4000-8000-0000000000f1';

let app;

/** @param {string} papel @param {object} pedido */
const chamar = (papel, pedido) => app.inject({ ...pedido, headers: { 'x-papel': papel } });

beforeEach(async () => {
  vi.clearAllMocks();

  for (const funcao of [
    apagarFilaDoTenant,
    atualizarFilaDoTenant,
    criarFilaDoTenant,
    definirLimiteDoAtendente,
    definirMinhaPresenca,
    definirRoteamento,
    listarFilasDoInbox,
    obterMinhaPresenca,
    obterPainelDoRoteamento,
  ]) {
    funcao.mockResolvedValue({ ok: true });
  }

  if (app) {
    await app.close();
  }

  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = { tenantId: TENANT, userId: USUARIO, role: req.headers['x-papel'] };
  });

  registerErrorHandlers(app);
  registrarRoteamento(app);
  await app.ready();
});

describe('papéis', () => {
  it.each([
    ['GET', '/atendimento/roteamento', undefined, ['DONO', 'MASTER'], ['OPERADOR', 'BOT']],
    ['PUT', '/atendimento/roteamento', { ativo: true }, ['DONO'], ['MASTER', 'OPERADOR', 'BOT']],
    ['POST', '/atendimento/filas', { nome: 'Vendas' }, ['DONO'], ['MASTER', 'OPERADOR']],
    ['PATCH', `/atendimento/filas/${FILA}`, { nome: 'X' }, ['DONO'], ['MASTER', 'OPERADOR']],
    ['DELETE', `/atendimento/filas/${FILA}`, undefined, ['DONO'], ['MASTER', 'OPERADOR']],
    [
      'PUT',
      `/atendimento/atendentes/${OUTRO}/limite`,
      { limite: 3 },
      ['DONO'],
      ['MASTER', 'OPERADOR'],
    ],
    ['GET', '/atendimento/filas', undefined, ['DONO', 'MASTER', 'OPERADOR'], ['BOT']],
    ['GET', '/atendimento/presenca', undefined, ['DONO', 'MASTER', 'OPERADOR'], ['BOT']],
    [
      'PUT',
      '/atendimento/presenca',
      { disponivel: false },
      ['DONO', 'OPERADOR'],
      ['MASTER', 'BOT'],
    ],
  ])('%s %s', async (method, url, payload, podem, naoPodem) => {
    for (const papel of podem) {
      expect((await chamar(papel, { method, url, payload })).statusCode).toBeLessThan(
        HTTP_STATUS.BAD_REQUEST,
      );
    }

    for (const papel of naoPodem) {
      expect((await chamar(papel, { method, url, payload })).statusCode).toBe(
        HTTP_STATUS.FORBIDDEN,
      );
    }
  });
});

describe('corpos', () => {
  it('PUT roteamento: limite padrão nulo por padrão; fora da faixa ou fracionado, 400', async () => {
    await chamar('DONO', {
      method: 'PUT',
      url: '/atendimento/roteamento',
      payload: { ativo: true },
    });

    expect(definirRoteamento).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'DONO' },
      { ativo: true, limitePadrao: null },
    );

    for (const limitePadrao of [0, 201, 2.5, '3', -1]) {
      const res = await chamar('DONO', {
        method: 'PUT',
        url: '/atendimento/roteamento',
        payload: { ativo: true, limitePadrao },
      });

      expect(res.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    }
  });

  it('chave a mais (tenantId, padrao, usuarioId) é 400 em todo corpo', async () => {
    const hostis = [
      ['PUT', '/atendimento/roteamento', { ativo: true, tenantId: OUTRO }],
      ['POST', '/atendimento/filas', { nome: 'Vendas', padrao: true }],
      ['PATCH', `/atendimento/filas/${FILA}`, { nome: 'X', tenantId: OUTRO }],
      ['PUT', `/atendimento/atendentes/${OUTRO}/limite`, { limite: 3, usuarioId: USUARIO }],
      ['PUT', '/atendimento/presenca', { disponivel: true, usuarioId: OUTRO }],
    ];

    for (const [method, url, payload] of hostis) {
      expect((await chamar('DONO', { method, url, payload })).statusCode).toBe(
        HTTP_STATUS.BAD_REQUEST,
      );
    }

    expect(definirRoteamento).not.toHaveBeenCalled();
    expect(criarFilaDoTenant).not.toHaveBeenCalled();
    expect(definirMinhaPresenca).not.toHaveBeenCalled();
  });

  it('fila: nome vazio, longo ou membro que não é uuid, 400; PATCH vazio, 400', async () => {
    for (const payload of [
      { nome: '   ' },
      { nome: 'x'.repeat(61) },
      { nome: 'Vendas', membros: ['nao-e-uuid'] },
    ]) {
      expect(
        (await chamar('DONO', { method: 'POST', url: '/atendimento/filas', payload })).statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    expect(
      (await chamar('DONO', { method: 'PATCH', url: `/atendimento/filas/${FILA}`, payload: {} }))
        .statusCode,
    ).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('POST fila: 201, nome aparado e membros vazios por padrão', async () => {
    const res = await chamar('DONO', {
      method: 'POST',
      url: '/atendimento/filas',
      payload: { nome: '  Vendas  ' },
    });

    expect(res.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(criarFilaDoTenant).toHaveBeenCalledWith(expect.anything(), {
      nome: 'Vendas',
      membros: [],
    });
  });

  it('id inválido no caminho: 400', async () => {
    expect(
      (await chamar('DONO', { method: 'DELETE', url: '/atendimento/filas/x' })).statusCode,
    ).toBe(HTTP_STATUS.BAD_REQUEST);

    expect(
      (
        await chamar('DONO', {
          method: 'PUT',
          url: '/atendimento/atendentes/x/limite',
          payload: { limite: 3 },
        })
      ).statusCode,
    ).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('presença: só booleano; o usuário é sempre o do token', async () => {
    expect(
      (
        await chamar('OPERADOR', {
          method: 'PUT',
          url: '/atendimento/presenca',
          payload: { disponivel: 'sim' },
        })
      ).statusCode,
    ).toBe(HTTP_STATUS.BAD_REQUEST);

    await chamar('OPERADOR', {
      method: 'PUT',
      url: '/atendimento/presenca',
      payload: { disponivel: false },
    });

    expect(definirMinhaPresenca).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' },
      { disponivel: false },
    );
  });

  it('limite do atendente: nulo volta ao padrão', async () => {
    await chamar('DONO', {
      method: 'PUT',
      url: `/atendimento/atendentes/${OUTRO}/limite`,
      payload: { limite: null },
    });

    expect(definirLimiteDoAtendente).toHaveBeenCalledWith(expect.anything(), OUTRO, {
      limite: null,
    });
  });
});
