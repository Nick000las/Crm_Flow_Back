/**
 * @file Testes de rota do rascunho do modo sombra (S1-D01): papéis do inbox, ids, corpo e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { registrarBot } from '../registro.js';
import {
  aprovarRascunho,
  assumirRascunhoDaConversa,
  editarRascunho,
  obterRascunhoPendente,
} from '../services/rascunhos.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/rascunhos.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const RASCUNHO = '00000000-0000-4000-8000-0000000000e1';
const BASE = `/atendimento/conversas/${CONVERSA}/rascunhos/${RASCUNHO}`;
const LONGO = 4_097;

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

  for (const fn of [
    obterRascunhoPendente,
    aprovarRascunho,
    editarRascunho,
    assumirRascunhoDaConversa,
  ]) {
    vi.mocked(fn).mockResolvedValue(/** @type {any} */ ({ rascunho: null }));
  }
});

const LEITOR = { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' };

describe('rotas do rascunho', () => {
  it('GET lê o pendente da conversa', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: `/atendimento/conversas/${CONVERSA}/rascunho`,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(obterRascunhoPendente).toHaveBeenCalledWith(LEITOR, CONVERSA);
  });

  it('BOT não entra (403)', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: `${BASE}/aprovar`,
      headers: { 'x-papel': 'BOT' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(aprovarRascunho).not.toHaveBeenCalled();
  });

  it('aprovar e assumir delegam com os ids', async () => {
    await app.inject({ method: 'POST', url: `${BASE}/aprovar`, payload: {} });
    await app.inject({ method: 'POST', url: `${BASE}/assumir` });

    expect(aprovarRascunho).toHaveBeenCalledWith(LEITOR, CONVERSA, RASCUNHO);
    expect(assumirRascunhoDaConversa).toHaveBeenCalledWith(LEITOR, CONVERSA, RASCUNHO);
  });

  it('editar exige texto de 1 a 4.096 caracteres', async () => {
    for (const payload of [{}, { texto: '   ' }, { texto: 'x'.repeat(LONGO) }]) {
      const resposta = await app.inject({ method: 'POST', url: `${BASE}/editar`, payload });

      expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    const resposta = await app.inject({
      method: 'POST',
      url: `${BASE}/editar`,
      payload: { texto: ' Abrimos às 9h. ' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(editarRascunho).toHaveBeenCalledWith(LEITOR, CONVERSA, RASCUNHO, {
      texto: 'Abrimos às 9h.',
    });
  });

  it('R-25: fila de envio fora chega ao front como 503 QUEUE_UNAVAILABLE com os detalhes', async () => {
    const mensagem =
      'O envio não saiu: a fila de mensagens está fora. O rascunho continua pendente, tente de novo';
    const details = { codigo: 'fila_indisponivel', estado: 'pendente', mensagemId: RASCUNHO };

    vi.mocked(aprovarRascunho).mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.QUEUE_UNAVAILABLE,
        message: mensagem,
        details,
      }),
    );

    const resposta = await app.inject({ method: 'POST', url: `${BASE}/aprovar`, payload: {} });

    expect(resposta.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);

    expect(resposta.json()).toMatchObject({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      data: null,
      error: { code: 'QUEUE_UNAVAILABLE', message: mensagem, details },
    });
  });

  it('id inválido: 400', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: `/atendimento/conversas/x/rascunhos/${RASCUNHO}/aprovar`,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});
