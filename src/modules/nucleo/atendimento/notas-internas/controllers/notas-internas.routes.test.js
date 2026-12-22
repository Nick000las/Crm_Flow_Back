/**
 * @file Testes de rota das notas internas (S2-G03): papel (DONO e OPERADOR escrevem; MASTER só
 * lê; BOT nunca) e validação (texto vazio ou grande, menção que não é id, menções demais).
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { LIMITES_DAS_NOTAS } from '../constants.js';
import { registrarNotasInternas } from '../registro.js';
import {
  colegasParaMencao,
  criarNotaNaConversa,
  editarNotaDaConversa,
  listarNotasDaConversa,
} from '../services/notas-internas.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/notas-internas.service.js', () => ({
  colegasParaMencao: vi.fn(),
  criarNotaNaConversa: vi.fn(),
  editarNotaDaConversa: vi.fn(),
  listarVersoesDaNota: vi.fn(),
  listarNotasDaConversa: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const COLEGA = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const URL_NOTAS = `/atendimento/conversas/${CONVERSA}/notas`;
const URL_COLEGAS = `/atendimento/conversas/${CONVERSA}/colegas-para-mencao`;

const SUFIXO_DO_ID = 12;

let app;

/** @param {number} quantos */
const idsDistintos = (quantos) =>
  Array.from(
    { length: quantos },
    (_, i) => `00000000-0000-4000-8000-${String(i).padStart(SUFIXO_DO_ID, '0')}`,
  );

/** @param {string} papel @param {object} extra */
const pedir = (papel, extra) => app.inject({ headers: { 'x-papel': papel }, ...extra });

beforeEach(async () => {
  vi.clearAllMocks();
  listarNotasDaConversa.mockResolvedValue({ itens: [] });
  colegasParaMencao.mockResolvedValue({ itens: [] });
  criarNotaNaConversa.mockResolvedValue({ id: 'n1' });

  if (app) {
    await app.close();
  }

  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = {
      tenantId: TENANT,
      userId: USUARIO,
      role: req.headers['x-papel'] ?? 'OPERADOR',
    };
  });

  registerErrorHandlers(app);
  registrarNotasInternas(app);
  await app.ready();
});

describe('papel', () => {
  it.each(['MASTER', 'DONO', 'OPERADOR'])('%s lê as notas e os colegas', async (papel) => {
    expect((await pedir(papel, { method: 'GET', url: URL_NOTAS })).statusCode).toBe(HTTP_STATUS.OK);

    expect((await pedir(papel, { method: 'GET', url: URL_COLEGAS })).statusCode).toBe(
      HTTP_STATUS.OK,
    );
  });

  it.each(['MASTER', 'BOT'])('%s não escreve nota (403)', async (papel) => {
    const resposta = await pedir(papel, {
      method: 'POST',
      url: URL_NOTAS,
      payload: { texto: 'Oi' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(criarNotaNaConversa).not.toHaveBeenCalled();
  });

  it('o BOT não lê as notas', async () => {
    expect((await pedir('BOT', { method: 'GET', url: URL_NOTAS })).statusCode).toBe(
      HTTP_STATUS.FORBIDDEN,
    );
  });

  it.each(['DONO', 'OPERADOR'])('%s escreve (201), com menção sem repetição', async (papel) => {
    const resposta = await pedir(papel, {
      method: 'POST',
      url: URL_NOTAS,
      payload: { texto: ' Confere o valor, @Ana ', mencoes: [COLEGA, COLEGA] },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(criarNotaNaConversa).toHaveBeenCalledWith(expect.any(Object), CONVERSA, {
      texto: 'Confere o valor, @Ana',
      mencoes: [COLEGA],
    });
  });
});

describe('editar a nota', () => {
  const url = `${URL_NOTAS}/${COLEGA}`;
  const payload = { texto: 'Nova', mencoes: [], editadaEm: null };

  it.each(['MASTER', 'BOT'])('%s não edita (403)', async (papel) => {
    const resposta = await pedir(papel, { method: 'PATCH', url, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(editarNotaDaConversa).not.toHaveBeenCalled();
  });

  it('OPERADOR edita; sem editadaEm é 400; não há rota de exclusão', async () => {
    expect((await pedir('OPERADOR', { method: 'PATCH', url, payload })).statusCode).toBe(
      HTTP_STATUS.OK,
    );

    expect(
      (await pedir('OPERADOR', { method: 'PATCH', url, payload: { texto: 'Nova' } })).statusCode,
    ).toBe(HTTP_STATUS.BAD_REQUEST);

    expect((await pedir('DONO', { method: 'DELETE', url })).statusCode).toBe(HTTP_STATUS.NOT_FOUND);
  });
});

describe('validação', () => {
  it.each([
    ['texto vazio', { texto: '  ' }],
    ['texto grande', { texto: 'a'.repeat(LIMITES_DAS_NOTAS.TEXTO_MAXIMO + 1) }],
    ['menção que não é id', { texto: 'Oi', mencoes: ['ana'] }],
    [
      'menções demais',
      { texto: 'Oi', mencoes: idsDistintos(LIMITES_DAS_NOTAS.MENCOES_MAXIMO + 1) },
    ],
    ['campo extra', { texto: 'Oi', canalId: 'x' }],
  ])('recusa %s (400)', async (_nome, payload) => {
    const resposta = await pedir('OPERADOR', { method: 'POST', url: URL_NOTAS, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(criarNotaNaConversa).not.toHaveBeenCalled();
  });

  it('a conversa tem de ser um id', async () => {
    const resposta = await pedir('OPERADOR', {
      method: 'POST',
      url: '/atendimento/conversas/x/notas',
      payload: { texto: 'Oi' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});
