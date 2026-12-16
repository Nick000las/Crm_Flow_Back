/**
 * @file Testes de rota das respostas rápidas (S2-G03): papel (só o DONO gerencia; a equipe lê; BOT
 * nunca), validação (atalho, variável desconhecida, texto grande) e delegação ao service.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { LIMITES_DAS_RESPOSTAS_RAPIDAS as LIMITES } from '../constants.js';
import { registrarRespostasRapidas } from '../registro.js';
import {
  apagarRespostaRapida,
  criarRespostaRapida,
  editarRespostaRapida,
  listarRespostasRapidas,
} from '../services/respostas-rapidas.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/respostas-rapidas.service.js', () => ({
  apagarRespostaRapida: vi.fn(),
  criarRespostaRapida: vi.fn(),
  editarRespostaRapida: vi.fn(),
  listarRespostasRapidas: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const RESPOSTA = '00000000-0000-4000-8000-0000000000d1';
const URL_LISTA = '/atendimento/respostas-rapidas';
const URL_ITEM = `${URL_LISTA}/${RESPOSTA}`;

let app;

/** @param {string} papel @param {object} extra */
const pedir = (papel, extra) => app.inject({ headers: { 'x-papel': papel }, ...extra });

beforeEach(async () => {
  vi.clearAllMocks();
  listarRespostasRapidas.mockResolvedValue({ itens: [], limite: LIMITES.POR_TENANT });
  criarRespostaRapida.mockResolvedValue({ id: RESPOSTA });
  editarRespostaRapida.mockResolvedValue({ id: RESPOSTA });
  apagarRespostaRapida.mockResolvedValue({ id: RESPOSTA, apagada: true });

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
  registrarRespostasRapidas(app);
  await app.ready();
});

describe('papel', () => {
  it.each(['MASTER', 'DONO', 'OPERADOR'])('%s lê as respostas', async (papel) => {
    expect((await pedir(papel, { method: 'GET', url: URL_LISTA })).statusCode).toBe(HTTP_STATUS.OK);
  });

  it('o BOT não lê', async () => {
    expect((await pedir('BOT', { method: 'GET', url: URL_LISTA })).statusCode).toBe(
      HTTP_STATUS.FORBIDDEN,
    );
  });

  it.each(['OPERADOR', 'MASTER', 'BOT'])('%s não gerencia (403)', async (papel) => {
    const payload = { atalho: 'ola', titulo: 'Olá', texto: 'Olá!' };
    const respostas = await Promise.all([
      pedir(papel, { method: 'POST', url: URL_LISTA, payload }),
      pedir(papel, { method: 'PATCH', url: URL_ITEM, payload: { ativa: false } }),
      pedir(papel, { method: 'DELETE', url: URL_ITEM }),
    ]);

    for (const resposta of respostas) {
      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(criarRespostaRapida).not.toHaveBeenCalled();
    expect(editarRespostaRapida).not.toHaveBeenCalled();
    expect(apagarRespostaRapida).not.toHaveBeenCalled();
  });

  it('o DONO cria (201), edita e apaga; o atalho perde a barra e as maiúsculas', async () => {
    const criar = await pedir('DONO', {
      method: 'POST',
      url: URL_LISTA,
      payload: { atalho: '/Ola', titulo: ' Olá ', texto: 'Oi, {{primeiro_nome|tudo bem}}!' },
    });

    expect(criar.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(criarRespostaRapida).toHaveBeenCalledWith(expect.objectContaining({ role: 'DONO' }), {
      atalho: 'ola',
      titulo: 'Olá',
      texto: 'Oi, {{primeiro_nome|tudo bem}}!',
    });

    expect(
      (await pedir('DONO', { method: 'PATCH', url: URL_ITEM, payload: { ativa: false } }))
        .statusCode,
    ).toBe(HTTP_STATUS.OK);

    expect((await pedir('DONO', { method: 'DELETE', url: URL_ITEM })).statusCode).toBe(
      HTTP_STATUS.OK,
    );
  });
});

describe('validação', () => {
  const base = { atalho: 'ola', titulo: 'Olá', texto: 'Olá!' };

  it.each([
    ['atalho com espaço', { atalho: 'ola mundo' }],
    ['atalho vazio', { atalho: '/' }],
    ['atalho grande', { atalho: 'a'.repeat(LIMITES.ATALHO_MAXIMO + 1) }],
    ['variável desconhecida', { texto: 'Seu CPF é {{cpf}}' }],
    ['variável mal fechada', { texto: 'Oi {{nome' }],
    ['texto grande', { texto: 'a'.repeat(LIMITES.TEXTO_MAXIMO + 1) }],
    ['título vazio', { titulo: '   ' }],
    ['campo extra', { extra: 1 }],
  ])('recusa %s (400)', async (_nome, troca) => {
    const resposta = await pedir('DONO', {
      method: 'POST',
      url: URL_LISTA,
      payload: { ...base, ...troca },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(criarRespostaRapida).not.toHaveBeenCalled();
  });

  it('PATCH sem campo é recusado', async () => {
    const resposta = await pedir('DONO', { method: 'PATCH', url: URL_ITEM, payload: {} });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});
