/**
 * @file Testes de rota do resumo do transbordo (S1-D05): papéis e validação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { gerarResumoComIA, obterResumoDoTransbordo } from '../services/resumo.service.js';
import { registrarRotasDoResumo } from './resumo.controller.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/resumo.service.js', () => ({
  gerarResumoComIA: vi.fn(),
  obterResumoDoTransbordo: vi.fn(),
}));

const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const URL = `/atendimento/conversas/${CONVERSA}/resumo-do-transbordo`;

let app;

beforeEach(async () => {
  vi.clearAllMocks();
  gerarResumoComIA.mockResolvedValue({ transbordo: null });
  obterResumoDoTransbordo.mockResolvedValue({ transbordo: null });

  await app?.close();
  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = { tenantId: 't', userId: 'u', role: req.headers['x-papel'] ?? 'OPERADOR' };
  });

  registerErrorHandlers(app);
  registrarRotasDoResumo(app);
  await app.ready();
});

const chamar = (method, papel, url = URL) =>
  app.inject({ method, url, headers: { 'x-papel': papel } });

describe('resumo do transbordo', () => {
  it('MASTER lê, mas não pede a IA', async () => {
    expect((await chamar('GET', 'MASTER')).statusCode).toBe(HTTP_STATUS.OK);
    expect((await chamar('POST', 'MASTER')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(gerarResumoComIA).not.toHaveBeenCalled();
  });

  it('BOT não entra e id inválido é 400', async () => {
    expect((await chamar('GET', 'BOT')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    const invalido = await chamar('GET', 'DONO', '/atendimento/conversas/x/resumo-do-transbordo');

    expect(invalido.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});
