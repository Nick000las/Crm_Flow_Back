/**
 * @file Testes de rota de atribuir, transferir e histórico (S1-E03): validação e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarInbox } from '../registro.js';
import {
  atribuirConversa,
  destinosDaTransferencia,
  historicoDaConversa,
  transferirConversa,
} from '../services/atribuicao.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/atribuicao.service.js', () => ({
  atribuirConversa: vi.fn(),
  destinosDaTransferencia: vi.fn(),
  historicoDaConversa: vi.fn(),
  transferirConversa: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const DESTINO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const NOTA_LONGA = 501;
const BASE = `/atendimento/conversas/${CONVERSA}`;

let app;

beforeEach(async () => {
  vi.clearAllMocks();
  atribuirConversa.mockResolvedValue({ conversaId: CONVERSA, alterou: true });
  transferirConversa.mockResolvedValue({ conversaId: CONVERSA, alterou: true });
  historicoDaConversa.mockResolvedValue({ itens: [] });
  destinosDaTransferencia.mockResolvedValue({ itens: [] });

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
  registrarInbox(app);
  await app.ready();
});

describe('POST atribuir', () => {
  it('sem corpo, pega para si', async () => {
    const res = await app.inject({ method: 'POST', url: `${BASE}/atribuir` });

    expect(res.statusCode).toBe(HTTP_STATUS.OK);

    expect(atribuirConversa).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' },
      CONVERSA,
      {},
    );
  });

  it('id de usuário inválido: 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `${BASE}/atribuir`,
      payload: { paraUsuarioId: 'x' },
    });

    expect(res.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('BOT: 403', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `${BASE}/atribuir`,
      headers: { 'x-papel': 'BOT' },
    });

    expect(res.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });
});

describe('POST transferir', () => {
  it('delega com destino e nota', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `${BASE}/transferir`,
      payload: { paraUsuarioId: DESTINO, nota: ' Cliente VIP ' },
    });

    expect(res.statusCode).toBe(HTTP_STATUS.OK);

    expect(transferirConversa).toHaveBeenCalledWith(expect.anything(), CONVERSA, {
      paraUsuarioId: DESTINO,
      nota: 'Cliente VIP',
    });
  });

  it('nota acima de 500: 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `${BASE}/transferir`,
      payload: { paraUsuarioId: DESTINO, nota: 'a'.repeat(NOTA_LONGA) },
    });

    expect(res.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(transferirConversa).not.toHaveBeenCalled();
  });

  it('sem destino: 400', async () => {
    const res = await app.inject({ method: 'POST', url: `${BASE}/transferir`, payload: {} });

    expect(res.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});

describe('GET historico e destinos', () => {
  it('MASTER lê o histórico', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `${BASE}/historico`,
      headers: { 'x-papel': 'MASTER' },
    });

    expect(res.statusCode).toBe(HTTP_STATUS.OK);
    expect(historicoDaConversa).toHaveBeenCalled();
  });

  it('lista os destinos', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/atendimento/usuarios-para-transferencia',
    });

    expect(res.statusCode).toBe(HTTP_STATUS.OK);
  });
});
