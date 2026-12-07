/**
 * @file Testes de rota do envio pelo inbox (S1-A02): papel, validação do envelope e delegação ao
 * serviço com o tenant e o usuário do login.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { TIPOS_DE_ENVIO } from '../../constants.js';
import { registrarEnvio } from '../registro.js';
import { enviarMensagem } from '../services/envio.service.js';

/**
 * Fastify mínimo com o contexto do ator no cabeçalho `x-papel` (ausente =
 * OPERADOR). A flag `atendimento.inbox` é do gate compartilhado, mockado.
 */

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/envio.service.js', () => ({ enviarMensagem: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const OUTRO_TENANT = '00000000-0000-4000-8000-000000000002';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000c2';
const URL = `/atendimento/conversas/${CONVERSA}/mensagens`;
const TEXTO = { tipo: 'texto', texto: 'Oi' };
const RESULTADO = {
  mensagemId: '00000000-0000-4000-8000-0000000000d1',
  envioEstado: 'enviado',
  statusEntrega: 'enviado',
  externalId: 'wamid.X',
  erroCodigo: null,
};

let app;

beforeEach(async () => {
  vi.clearAllMocks();
  enviarMensagem.mockResolvedValue(RESULTADO);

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

/** @param {unknown} payload @param {Record<string, string>} [headers] */
const enviar = (payload, headers = {}, url = URL) =>
  app.inject({ method: 'POST', url, payload, headers });

describe('POST /atendimento/conversas/:conversaId/mensagens', () => {
  it.each(['OPERADOR', 'DONO'])('%s envia: 201 com o estado do envio', async (papel) => {
    const resposta = await enviar(TEXTO, { 'x-papel': papel });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(resposta.json().data).toEqual({ ...RESULTADO, erroMotivo: null });

    expect(enviarMensagem).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      mensagem: TEXTO,
      tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
      usuarioId: USUARIO,
      leitor: { usuarioId: USUARIO, papel },
    });
  });

  it.each(['MASTER', 'BOT'])('%s → 403 sem chamar o serviço', async (papel) => {
    const resposta = await enviar(TEXTO, { 'x-papel': papel });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(enviarMensagem).not.toHaveBeenCalled();
  });

  it.each([
    ['sem tipo', { texto: 'Oi' }],
    ['template (fica no fluxo do C10)', { tipo: 'template', nome: 'x', idioma: 'pt_BR' }],
    ['tipo desconhecido', { tipo: 'figurinha' }],
  ])('%s → 400 sem chamar o serviço', async (_nome, payload) => {
    const resposta = await enviar(payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(enviarMensagem).not.toHaveBeenCalled();
  });

  it('conversa fora do formato → 400', async () => {
    const resposta = await enviar(TEXTO, {}, '/atendimento/conversas/abc/mensagens');

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(enviarMensagem).not.toHaveBeenCalled();
  });

  it('tenantId no corpo não troca o tenant do login', async () => {
    await enviar({ ...TEXTO, tenantId: OUTRO_TENANT });

    expect(enviarMensagem.mock.calls[0][0].tenantId).toBe(TENANT);
  });

  it('erro do serviço passa pelo handler (404 da conversa)', async () => {
    enviarMensagem.mockRejectedValue(erroNaoEncontrado('Conversa não encontrada'));

    const resposta = await enviar(TEXTO);

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(resposta.json().error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
  });
});
