/**
 * @file Testes de rota dos campos que o bot coleta (CFG-05): papel, formato do corpo e delegação.
 */
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { LIMITES_DOS_CAMPOS } from '../constants.js';
import { registrarConfiguracao } from '../registro.js';
import { definirCamposDoBot, obterCamposDoBot } from '../services/campos.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/campos.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const URL = '/atendimento/configuracao/campos';
const CAMPOS = [{ chave: 'nome', obrigatorio: true }];

let app;

beforeEach(async () => {
  vi.clearAllMocks();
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

afterEach(() => app.close());

describe('papel', () => {
  it.each(['GET', 'PUT'])('%s para MASTER ou OPERADOR → 403', async (method) => {
    for (const papel of ['MASTER', 'OPERADOR']) {
      const resposta = await app.inject({
        method,
        url: URL,
        headers: { 'x-papel': papel },
        payload: { campos: CAMPOS },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(obterCamposDoBot).not.toHaveBeenCalled();
    expect(definirCamposDoBot).not.toHaveBeenCalled();
  });
});

describe('GET e PUT', () => {
  it('GET lê os campos do tenant do ator', async () => {
    obterCamposDoBot.mockResolvedValue({ campos: [] });

    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(obterCamposDoBot).toHaveBeenCalledWith(TENANT);
  });

  it('PUT delega ao service com o usuário do ator', async () => {
    definirCamposDoBot.mockResolvedValue({ campos: [] });

    const resposta = await app.inject({ method: 'PUT', url: URL, payload: { campos: CAMPOS } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(definirCamposDoBot).toHaveBeenCalledWith(TENANT, {
      campos: CAMPOS,
      usuarioId: USUARIO,
    });
  });

  it.each([
    ['sem a lista', {}],
    ['sem obrigatorio', { campos: [{ chave: 'nome' }] }],
    ['chave repetida', { campos: [...CAMPOS, ...CAMPOS] }],
    ['campo desconhecido', { campos: CAMPOS, ligado: true }],
    [
      'acima do limite',
      {
        campos: Array.from({ length: LIMITES_DOS_CAMPOS.MAXIMO + 1 }, (_, i) => ({
          chave: `c${i}`,
          obrigatorio: false,
        })),
      },
    ],
  ])('PUT recusa %s (400, sem chamar o service)', async (_caso, payload) => {
    const resposta = await app.inject({ method: 'PUT', url: URL, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(definirCamposDoBot).not.toHaveBeenCalled();
  });
});
