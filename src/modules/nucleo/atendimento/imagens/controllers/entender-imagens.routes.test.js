/**
 * @file Testes de rota da chave "entender imagens" (S2-D05): só o DONO, corpo estrito, delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarConfiguracao } from '../../configuracao/registro.js';
import {
  definirEntenderImagens,
  obterEntenderImagens,
} from '../services/entender-imagens.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/entender-imagens.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const URL = '/atendimento/configuracao/entender-imagens';
const CINCO = 5;
const DUZENTOS = 200;
const RESPOSTA = {
  ligado: false,
  disponivel: true,
  limites: { porConversaNaHora: CINCO, porTenantNoDia: DUZENTOS, megabytesPorImagem: CINCO },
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

describe('papel', () => {
  it.each(['GET', 'PUT'])('%s para MASTER, OPERADOR ou BOT → 403', async (method) => {
    for (const papel of ['MASTER', 'OPERADOR', 'BOT']) {
      const resposta = await app.inject({
        method,
        url: URL,
        headers: { 'x-papel': papel },
        payload: { ligado: true },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(obterEntenderImagens).not.toHaveBeenCalled();
    expect(definirEntenderImagens).not.toHaveBeenCalled();
  });
});

describe('GET e PUT', () => {
  it('GET devolve a chave do tenant do ator', async () => {
    obterEntenderImagens.mockResolvedValue(RESPOSTA);

    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(RESPOSTA);
    expect(obterEntenderImagens).toHaveBeenCalledWith(TENANT);
  });

  it('PUT liga, com o usuário que ligou', async () => {
    definirEntenderImagens.mockResolvedValue({ ...RESPOSTA, ligado: true });

    const resposta = await app.inject({ method: 'PUT', url: URL, payload: { ligado: true } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data.ligado).toBe(true);

    expect(definirEntenderImagens).toHaveBeenCalledWith(TENANT, {
      ligado: true,
      usuarioId: USUARIO,
    });
  });

  it.each([{}, { ligado: 'sim' }, { ligado: true, extra: 1 }])(
    'PUT com corpo inválido %j → 400',
    async (payload) => {
      const resposta = await app.inject({ method: 'PUT', url: URL, payload });

      expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(definirEntenderImagens).not.toHaveBeenCalled();
    },
  );
});
