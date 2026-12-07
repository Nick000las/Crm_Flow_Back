/**
 * @file Testes de rota da leitura pelo inbox (S1-A06): papel, formato do id e delegação ao serviço
 * com o tenant e o usuário do login.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { registrarEnvio } from '../registro.js';
import { marcarConversaComoLida } from '../services/leitura.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/envio.service.js', () => ({ enviarMensagem: vi.fn() }));
vi.mock('../services/leitura.service.js', () => ({ marcarConversaComoLida: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000c2';
const URL = `/atendimento/conversas/${CONVERSA}/lida`;
const RESULTADO = { marcada: true };

let app;

beforeEach(async () => {
  vi.clearAllMocks();
  marcarConversaComoLida.mockResolvedValue(RESULTADO);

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
  registrarEnvio(app);
  await app.ready();
});

/** @param {string} [url] @param {Record<string, string>} [headers] */
const marcar = (url = URL, headers = {}) => app.inject({ method: 'POST', url, headers });

describe('POST /atendimento/conversas/:conversaId/lida', () => {
  it.each(['OPERADOR', 'DONO'])('%s marca como lida: 200 com o resultado', async (papel) => {
    const resposta = await marcar(URL, { 'x-papel': papel });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(RESULTADO);

    expect(marcarConversaComoLida).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      ator: { usuarioId: USUARIO, papel },
    });
  });

  it.each(['MASTER', 'BOT'])('%s → 403 sem chamar o serviço', async (papel) => {
    const resposta = await marcar(URL, { 'x-papel': papel });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(marcarConversaComoLida).not.toHaveBeenCalled();
  });

  it('conversa fora do formato → 400 sem chamar o serviço', async () => {
    const resposta = await marcar('/atendimento/conversas/abc/lida');

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(marcarConversaComoLida).not.toHaveBeenCalled();
  });

  it('conversa que o papel não vê → 404 (vem do serviço)', async () => {
    marcarConversaComoLida.mockRejectedValue(erroNaoEncontrado('Conversa não encontrada'));

    const resposta = await marcar();

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
  });

  it('tenantId no corpo não troca o tenant do login', async () => {
    await app.inject({
      method: 'POST',
      url: URL,
      payload: { tenantId: '00000000-0000-4000-8000-000000000002' },
    });

    expect(marcarConversaComoLida.mock.calls[0][0].tenantId).toBe(TENANT);
  });
});
