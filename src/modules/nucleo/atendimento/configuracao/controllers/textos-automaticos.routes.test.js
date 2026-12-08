/**
 * @file Testes de rota dos textos automáticos (S1-C09): papel, formato do corpo e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarConfiguracao } from '../registro.js';
import {
  definirTextosAutomaticos,
  obterTextosAutomaticos,
} from '../services/textos-automaticos.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/textos-automaticos.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const URL = '/atendimento/configuracao/mensagens-automaticas';
const CORPO = {
  boasVindas: 'Olá!',
  foraDoHorario: '',
  inatividade: '',
  inatividadeHoras: null,
};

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

describe('textos automáticos', () => {
  it.each(['GET', 'PUT'])('%s para MASTER ou OPERADOR → 403', async (method) => {
    for (const papel of ['MASTER', 'OPERADOR']) {
      const resposta = await app.inject({
        method,
        url: URL,
        headers: { 'x-papel': papel },
        payload: CORPO,
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(obterTextosAutomaticos).not.toHaveBeenCalled();
    expect(definirTextosAutomaticos).not.toHaveBeenCalled();
  });

  it('GET lê o tenant do ator; PUT delega com o usuário do ator', async () => {
    obterTextosAutomaticos.mockResolvedValue(CORPO);
    definirTextosAutomaticos.mockResolvedValue(CORPO);

    expect((await app.inject({ method: 'GET', url: URL })).statusCode).toBe(HTTP_STATUS.OK);

    const gravou = await app.inject({ method: 'PUT', url: URL, payload: CORPO });

    expect(gravou.statusCode).toBe(HTTP_STATUS.OK);
    expect(obterTextosAutomaticos).toHaveBeenCalledWith(TENANT);
    expect(definirTextosAutomaticos).toHaveBeenCalledWith(TENANT, { ...CORPO, usuarioId: USUARIO });
  });

  it('PUT recusa campo desconhecido, faltando ou de tipo errado (400)', async () => {
    for (const payload of [
      { ...CORPO, tenantId: TENANT },
      { boasVindas: 'x' },
      { ...CORPO, inatividadeHoras: '3' },
    ]) {
      const resposta = await app.inject({ method: 'PUT', url: URL, payload });

      expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    expect(definirTextosAutomaticos).not.toHaveBeenCalled();
  });
});
