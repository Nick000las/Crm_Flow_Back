/**
 * @file Testes de rota das promessas proibidas do dono (S1-C07): papel, limites do corpo e
 * delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarConfiguracao } from '../registro.js';
import { definirPromessas, obterPromessas } from '../services/promessas.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/promessas.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const URL = '/atendimento/configuracao/promessas-proibidas';
const MAXIMO = 30;
const CARACTERES_MAX = 80;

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
        payload: { promessas: [] },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(obterPromessas).not.toHaveBeenCalled();
    expect(definirPromessas).not.toHaveBeenCalled();
  });
});

describe('GET e PUT', () => {
  it('GET devolve a lista do tenant do ator', async () => {
    obterPromessas.mockResolvedValue({ promessas: ['brinde'] });

    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ promessas: ['brinde'] });
    expect(obterPromessas).toHaveBeenCalledWith(TENANT);
  });

  it('PUT apara os termos e delega com o usuário do ator', async () => {
    definirPromessas.mockResolvedValue({ promessas: ['brinde'] });

    const resposta = await app.inject({
      method: 'PUT',
      url: URL,
      payload: { promessas: ['  brinde  '] },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(definirPromessas).toHaveBeenCalledWith(TENANT, {
      promessas: ['brinde'],
      usuarioId: USUARIO,
    });
  });

  it.each([
    ['sem o campo', {}],
    ['não é lista', { promessas: 'brinde' }],
    ['termo curto', { promessas: ['ab'] }],
    ['termo longo', { promessas: ['x'.repeat(CARACTERES_MAX + 1)] }],
    ['com HTML', { promessas: ['<b>brinde</b>'] }],
    ['com quebra de linha', { promessas: ['brinde\nfrete'] }],
    ['itens demais', { promessas: Array.from({ length: MAXIMO + 1 }, (_, i) => `termo ${i}`) }],
    ['campo desconhecido', { promessas: [], extra: true }],
  ])('PUT %s → 400, sem chamar o service', async (_caso, payload) => {
    const resposta = await app.inject({ method: 'PUT', url: URL, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(definirPromessas).not.toHaveBeenCalled();
  });
});
