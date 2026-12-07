/**
 * @file Testes de rota da configuração do transbordo (S1-D04): papel, formato e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarTransbordo } from '../registro.js';
import {
  definirConfigDoTransbordo,
  obterConfigDoTransbordo,
} from '../services/transbordo.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/transbordo.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const URL = '/atendimento/configuracao/transbordo';
const MUITOS = 51;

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
  registrarTransbordo(app);
  await app.ready();
  vi.mocked(obterConfigDoTransbordo).mockResolvedValue({ pedidoHumano: [] });
  vi.mocked(definirConfigDoTransbordo).mockResolvedValue({ pedidoHumano: [] });
});

describe('configuração do transbordo', () => {
  it.each(['MASTER', 'OPERADOR'])('%s → 403', async (papel) => {
    const resposta = await app.inject({ method: 'GET', url: URL, headers: { 'x-papel': papel } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('DONO lê', async () => {
    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(obterConfigDoTransbordo).toHaveBeenCalledWith(TENANT);
  });

  it('PUT tira repetidos e passa quem alterou', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: URL,
      payload: { pedidoHumano: ['Vendedor', 'vendedor'], assuntosParaHumano: ['reembolso'] },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(definirConfigDoTransbordo).toHaveBeenCalledWith(TENANT, {
      pedidoHumano: ['Vendedor'],
      palavrasDeRisco: [],
      assuntosParaHumano: ['reembolso'],
      usuarioId: USUARIO,
    });
  });

  it('PUT recusa termo curto, lista longa e campo desconhecido', async () => {
    for (const payload of [
      { pedidoHumano: ['a'] },
      { palavrasDeRisco: Array.from({ length: MUITOS }, (_, i) => `termo ${i}`) },
      { outro: [] },
    ]) {
      const resposta = await app.inject({ method: 'PUT', url: URL, payload });

      expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    expect(definirConfigDoTransbordo).not.toHaveBeenCalled();
  });
});
