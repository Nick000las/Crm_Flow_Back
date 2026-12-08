/**
 * @file Testes de rota do bot na conversa (S1-D07): papéis do inbox, id, corpo e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarBot } from '../registro.js';
import {
  devolverAoBot,
  obterBotDaConversa,
  pausarBot,
} from '../services/bot-na-conversa.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/bot-na-conversa.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const BASE = `/atendimento/conversas/${CONVERSA}/bot`;
const MINUTOS = 30;
const SETE_DIAS_E_UM = 10_081;
const POUCO = 4;
const FRACAO = 1.5;

let app;

beforeEach(async () => {
  vi.clearAllMocks();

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
  registrarBot(app);
  await app.ready();

  for (const fn of [obterBotDaConversa, devolverAoBot, pausarBot]) {
    vi.mocked(fn).mockResolvedValue(/** @type {any} */ ({ bot: null }));
  }
});

const LEITOR = { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' };

describe('rotas do bot na conversa', () => {
  it('GET lê o estado', async () => {
    const resposta = await app.inject({ method: 'GET', url: BASE });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(obterBotDaConversa).toHaveBeenCalledWith(LEITOR, CONVERSA);
  });

  it('devolver delega com o id e recusa corpo desconhecido', async () => {
    const ok = await app.inject({ method: 'POST', url: `${BASE}/devolver` });

    expect(ok.statusCode).toBe(HTTP_STATUS.OK);
    expect(devolverAoBot).toHaveBeenCalledWith(LEITOR, CONVERSA);

    const extra = await app.inject({
      method: 'POST',
      url: `${BASE}/devolver`,
      payload: { modo: 'autopilot' },
    });

    expect(extra.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('pausar exige minutos inteiros de 5 a 10.080', async () => {
    for (const payload of [
      {},
      { minutos: POUCO },
      { minutos: SETE_DIAS_E_UM },
      { minutos: FRACAO },
    ]) {
      const resposta = await app.inject({ method: 'POST', url: `${BASE}/pausar`, payload });

      expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    const resposta = await app.inject({
      method: 'POST',
      url: `${BASE}/pausar`,
      payload: { minutos: MINUTOS },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(pausarBot).toHaveBeenCalledWith(LEITOR, CONVERSA, { minutos: MINUTOS });
  });

  it('BOT não entra (403); id inválido: 400', async () => {
    const bot = await app.inject({
      method: 'POST',
      url: `${BASE}/devolver`,
      headers: { 'x-papel': 'BOT' },
    });

    expect(bot.statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    const invalido = await app.inject({ method: 'GET', url: '/atendimento/conversas/x/bot' });

    expect(invalido.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(devolverAoBot).not.toHaveBeenCalled();
    expect(obterBotDaConversa).not.toHaveBeenCalled();
  });
});
