/**
 * @file Testes de rota da espera para juntar as mensagens picadas (S1-C02): papel, limites do
 * corpo e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { ESPERA_PARA_AGRUPAR } from '../constants.js';
import { registrarConfiguracao } from '../registro.js';
import { definirEspera, obterEspera } from '../services/espera.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/espera.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const URL = '/atendimento/configuracao/espera-para-agrupar';
const LIMITES = {
  padrao: ESPERA_PARA_AGRUPAR.PADRAO_SEGUNDOS,
  minimo: ESPERA_PARA_AGRUPAR.MINIMO_SEGUNDOS,
  maximo: ESPERA_PARA_AGRUPAR.MAXIMO_SEGUNDOS,
};
const DOZE = 12;
const RESPOSTA = { segundos: DOZE, ...LIMITES };
const ABAIXO = 1;
const ACIMA = 31;
const QUEBRADO = 2.5;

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
  registrarConfiguracao(app);
  await app.ready();
});

describe('papel', () => {
  it.each(['GET', 'PUT'])('%s para MASTER, OPERADOR ou BOT → 403', async (method) => {
    for (const papel of ['MASTER', 'OPERADOR', 'BOT']) {
      const resposta = await app.inject({
        method,
        url: URL,
        headers: { 'x-papel': papel },
        payload: { segundos: DOZE },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(obterEspera).not.toHaveBeenCalled();
    expect(definirEspera).not.toHaveBeenCalled();
  });
});

describe('GET e PUT', () => {
  it('GET devolve a espera do tenant do ator', async () => {
    obterEspera.mockResolvedValue(RESPOSTA);

    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(RESPOSTA);
    expect(obterEspera).toHaveBeenCalledWith(TENANT);
  });

  it('PUT delega ao service com o usuário do ator', async () => {
    definirEspera.mockResolvedValue(RESPOSTA);

    const resposta = await app.inject({ method: 'PUT', url: URL, payload: { segundos: DOZE } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(definirEspera).toHaveBeenCalledWith(TENANT, { segundos: DOZE, usuarioId: USUARIO });
  });

  it.each([
    ['abaixo de 2 s', { segundos: ABAIXO }],
    ['acima de 30 s', { segundos: ACIMA }],
    ['não inteiro', { segundos: QUEBRADO }],
    ['texto', { segundos: '10' }],
    ['sem o campo', {}],
    ['campo desconhecido', { segundos: DOZE, ms: DOZE }],
  ])('PUT %s → 400, sem chamar o service', async (_caso, payload) => {
    const resposta = await app.inject({ method: 'PUT', url: URL, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(definirEspera).not.toHaveBeenCalled();
  });
});
