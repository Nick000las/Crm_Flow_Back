/**
 * @file Testes de rota da mídia de uma mensagem pelo inbox (S1-E05): papel, flag, validação dos
 * ids, delegação ao service e os status do service (404, 410).
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { registrarInbox } from '../registro.js';
import { obterMidiaDaMensagem } from '../services/midia.service.js';

const flag = vi.hoisted(() => ({ ligada: true }));

vi.mock('#core/tenant/feature-flags.js', async () => {
  const { AppError } = await import('#core/errors/app-error.js');
  const { HTTP_STATUS } = await import('#shared/constants/index.js');

  return {
    exigirFeature: vi.fn(() => async () => {
      if (!flag.ligada) {
        throw new AppError({
          statusCode: HTTP_STATUS.FORBIDDEN,
          code: 'FEATURE_NOT_ENABLED',
          message: 'x',
        });
      }
    }),
  };
});

vi.mock('../services/inbox.service.js', () => ({
  listarConversas: vi.fn(),
  listarMensagens: vi.fn(),
  obterConversa: vi.fn(),
}));

vi.mock('../services/vinculo.service.js', () => ({
  buscarPessoasDaConversa: vi.fn(),
  vincularPessoaAConversa: vi.fn(),
}));

vi.mock('../services/midia.service.js', () => ({ obterMidiaDaMensagem: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const MENSAGEM = '00000000-0000-4000-8000-0000000000d1';
const URL_MIDIA = `/atendimento/conversas/${CONVERSA}/mensagens/${MENSAGEM}/midia`;
const TAMANHO = 10;
const RESPOSTA = {
  url: 'https://armazenamento.test/assinada',
  expiraEm: '2026-12-07T10:05:00.000Z',
  mime: 'audio/ogg',
  nome: null,
  tamanho: TAMANHO,
};

let app;

beforeEach(async () => {
  vi.clearAllMocks();
  flag.ligada = true;
  obterMidiaDaMensagem.mockResolvedValue(RESPOSTA);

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

const pedir = (url = URL_MIDIA, papel = 'OPERADOR') =>
  app.inject({ method: 'GET', url, headers: { 'x-papel': papel } });

describe('GET .../mensagens/:mensagemId/midia', () => {
  it.each(['MASTER', 'DONO', 'OPERADOR'])(
    '%s chega ao service com o próprio papel',
    async (papel) => {
      const resposta = await pedir(URL_MIDIA, papel);

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
      expect(resposta.json().data).toEqual(RESPOSTA);

      expect(obterMidiaDaMensagem).toHaveBeenCalledWith(
        { tenantId: TENANT, userId: USUARIO, role: papel },
        CONVERSA,
        MENSAGEM,
      );
    },
  );

  it('BOT leva 403; flag desligada, 403; nada é lido', async () => {
    expect((await pedir(URL_MIDIA, 'BOT')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    flag.ligada = false;

    expect((await pedir(URL_MIDIA, 'DONO')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(obterMidiaDaMensagem).not.toHaveBeenCalled();
  });

  it('id inválido: 400 sem chamar o service', async () => {
    const resposta = await pedir(`/atendimento/conversas/${CONVERSA}/mensagens/x/midia`);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(obterMidiaDaMensagem).not.toHaveBeenCalled();
  });

  it('repassa o 404 (fora do alcance) e o 410 (retenção) do service', async () => {
    obterMidiaDaMensagem.mockRejectedValueOnce(erroNaoEncontrado('Conversa não encontrada'));

    expect((await pedir()).statusCode).toBe(HTTP_STATUS.NOT_FOUND);

    obterMidiaDaMensagem.mockRejectedValueOnce(
      new AppError({
        statusCode: HTTP_STATUS.GONE,
        code: ERROR_CODES.MIDIA_EXPIRADA,
        message: 'x',
      }),
    );

    const expirada = await pedir();

    expect(expirada.statusCode).toBe(HTTP_STATUS.GONE);
    expect(expirada.json().error.code).toBe(ERROR_CODES.MIDIA_EXPIRADA);
  });
});
