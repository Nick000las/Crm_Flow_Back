/**
 * @file Testes de rota das instruções do bot (CFG-04): papel, formato do corpo e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarConfiguracao } from '../registro.js';
import { definirInstrucoes, obterInstrucoes } from '../services/instrucoes.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/instrucoes.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const URL = '/atendimento/configuracao/instrucoes';
const LIMITE = 4_000;
const NUMERO_INVALIDO = 5;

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
  it.each(['GET', 'PUT'])('%s para MASTER ou OPERADOR → 403', async (method) => {
    for (const papel of ['MASTER', 'OPERADOR']) {
      const resposta = await app.inject({
        method,
        url: URL,
        headers: { 'x-papel': papel },
        payload: { instrucoes: 'x' },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(obterInstrucoes).not.toHaveBeenCalled();
    expect(definirInstrucoes).not.toHaveBeenCalled();
  });
});

describe('GET e PUT', () => {
  it('GET devolve o texto do tenant do ator', async () => {
    obterInstrucoes.mockResolvedValue({ instrucoes: 'Oi', limite: LIMITE });

    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(obterInstrucoes).toHaveBeenCalledWith(TENANT);
  });

  it('PUT delega ao service com o usuário do ator', async () => {
    definirInstrucoes.mockResolvedValue({ instrucoes: 'Oi', limite: LIMITE });

    const resposta = await app.inject({ method: 'PUT', url: URL, payload: { instrucoes: 'Oi' } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(definirInstrucoes).toHaveBeenCalledWith(TENANT, {
      instrucoes: 'Oi',
      usuarioId: USUARIO,
    });
  });

  it('PUT recusa campo desconhecido e corpo sem o texto (400, sem chamar o service)', async () => {
    const extra = await app.inject({
      method: 'PUT',
      url: URL,
      payload: { instrucoes: 'Oi', ligado: true },
    });
    const semTexto = await app.inject({ method: 'PUT', url: URL, payload: {} });
    const numero = await app.inject({
      method: 'PUT',
      url: URL,
      payload: { instrucoes: NUMERO_INVALIDO },
    });

    expect(extra.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(semTexto.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(numero.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(definirInstrucoes).not.toHaveBeenCalled();
  });
});
