/**
 * @file Testes de rota do prazo de aprovação (S1-D02): papel, formato e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { definirConfigDoPrazo, obterConfigDoPrazo } from '../services/prazo.service.js';
import { registrarRotasDoPrazo } from './prazo.controller.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/prazo.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const URL = '/atendimento/configuracao/prazo-aprovacao';
const PRAZO = 30;
const CURTO = 4;
const LONGO = 1_441;
const QUEBRADO = 7.5;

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
      role: req.headers['x-papel'] ?? 'DONO',
    };
  });

  registerErrorHandlers(app);
  registrarRotasDoPrazo(app);
  await app.ready();
  vi.mocked(obterConfigDoPrazo).mockResolvedValue(/** @type {any} */ ({ acao: 'segurar' }));
  vi.mocked(definirConfigDoPrazo).mockResolvedValue(/** @type {any} */ ({ acao: 'segurar' }));
});

describe('configuração do prazo de aprovação', () => {
  it.each(['MASTER', 'OPERADOR', 'BOT'])('%s → 403', async (papel) => {
    const resposta = await app.inject({ method: 'GET', url: URL, headers: { 'x-papel': papel } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it.each([
    [{}],
    [{ acao: 'apagar', prazoMinutos: PRAZO }],
    [{ acao: 'enviar', prazoMinutos: null }],
    [{ acao: 'avisar', prazoMinutos: null }],
    [{ acao: 'segurar', prazoMinutos: CURTO }],
    [{ acao: 'segurar', prazoMinutos: LONGO }],
    [{ acao: 'segurar', prazoMinutos: QUEBRADO }],
    [{ acao: 'segurar', prazoMinutos: PRAZO, extra: true }],
  ])('PUT %j → 400', async (payload) => {
    const resposta = await app.inject({ method: 'PUT', url: URL, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(definirConfigDoPrazo).not.toHaveBeenCalled();
  });

  it('PUT válido delega com o usuário', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: URL,
      payload: { acao: 'avisar', prazoMinutos: PRAZO },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(definirConfigDoPrazo).toHaveBeenCalledWith(TENANT, {
      acao: 'avisar',
      prazoMinutos: PRAZO,
      usuarioId: USUARIO,
    });
  });
});
