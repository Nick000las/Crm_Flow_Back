/**
 * @file Testes de rota da chave do bot (CFG-02): papel, validação e delegação ao service.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { registrarConfiguracao } from '../registro.js';
import {
  definirBotDoCanal,
  definirBotGeral,
  obterConfiguracaoDoBot,
} from '../services/bot.service.js';

/**
 * Rotas da chave do bot com um Fastify mínimo: o `index.js` do módulo ainda não
 * chama `registrarConfiguracao`, então o `buildApp` não as montaria. O contexto
 * do ator vem do cabeçalho `x-papel` (ausente = DONO; `x-sem-contexto` = sem login).
 * A flag `atendimento.ia` é coberta pelo gate compartilhado, aqui mockado.
 */

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/bot.service.js', () => ({
  obterConfiguracaoDoBot: vi.fn(),
  definirBotGeral: vi.fn(),
  definirBotDoCanal: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const URL = '/atendimento/configuracao/bot';
const URL_DO_CANAL = `${URL}/canais/${CANAL}`;
const CONFIGURACAO = {
  ligado: true,
  canais: [{ id: CANAL, nome: 'Vendas', estado: 'ativo', ligado: true }],
};

let app;

/** @param {string} papel */
const comPapel = (papel) => ({ 'x-papel': papel });

beforeEach(async () => {
  vi.clearAllMocks();
  obterConfiguracaoDoBot.mockResolvedValue(CONFIGURACAO);
  definirBotGeral.mockResolvedValue(CONFIGURACAO);
  definirBotDoCanal.mockResolvedValue(CONFIGURACAO);

  if (app) {
    await app.close();
  }

  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    const papel = req.headers['x-papel'] ?? 'DONO';

    req.tenantContext =
      req.headers['x-sem-contexto'] !== undefined
        ? null
        : { tenantId: TENANT, userId: USUARIO, role: papel };
  });

  registerErrorHandlers(app);
  registrarConfiguracao(app);
  await app.ready();
});

describe('papel', () => {
  it.each([
    ['GET', URL, undefined],
    ['PUT', URL, { ligado: false }],
    ['PUT', URL_DO_CANAL, { ligado: false }],
  ])('%s %s para MASTER ou OPERADOR → 403 FORBIDDEN', async (method, url, payload) => {
    for (const papel of ['MASTER', 'OPERADOR']) {
      const resposta = await app.inject({ method, url, headers: comPapel(papel), payload });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    }

    expect(obterConfiguracaoDoBot).not.toHaveBeenCalled();
    expect(definirBotGeral).not.toHaveBeenCalled();
    expect(definirBotDoCanal).not.toHaveBeenCalled();
  });

  it('sem contexto de login → 403', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: URL,
      headers: { 'x-sem-contexto': '1' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(obterConfiguracaoDoBot).not.toHaveBeenCalled();
  });
});

describe('leitura', () => {
  it('GET devolve a configuração do tenant do ator', async () => {
    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(CONFIGURACAO);
    expect(obterConfiguracaoDoBot).toHaveBeenCalledWith(TENANT);
  });
});

describe('chave geral', () => {
  it('PUT grava com o DONO como autor', async () => {
    const resposta = await app.inject({ method: 'PUT', url: URL, payload: { ligado: false } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(CONFIGURACAO);
    expect(definirBotGeral).toHaveBeenCalledWith(TENANT, { ligado: false, usuarioId: USUARIO });
  });

  it.each([
    ['ligado ausente', {}],
    ['ligado como texto', { ligado: 'sim' }],
    ['campo desconhecido', { ligado: true, tenantId: TENANT }],
  ])('%s → 400 e nada gravado', async (_nome, payload) => {
    const resposta = await app.inject({ method: 'PUT', url: URL, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(definirBotGeral).not.toHaveBeenCalled();
  });
});

describe('chave do canal', () => {
  it('PUT grava a chave do canal com o DONO como autor', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: URL_DO_CANAL,
      payload: { ligado: false },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(definirBotDoCanal).toHaveBeenCalledWith(TENANT, CANAL, {
      ligado: false,
      usuarioId: USUARIO,
    });
  });

  it('id de canal que não é UUID → 400', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: `${URL}/canais/nao-e-uuid`,
      payload: { ligado: false },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(definirBotDoCanal).not.toHaveBeenCalled();
  });

  it('canal inexistente → 404 vindo do service', async () => {
    definirBotDoCanal.mockRejectedValue(erroNaoEncontrado('Canal não encontrado'));

    const resposta = await app.inject({
      method: 'PUT',
      url: URL_DO_CANAL,
      payload: { ligado: false },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
  });

  it('ligar com bloqueio → 409 do service chega com o código estável e a lista', async () => {
    definirBotGeral.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.RESOURCE_CONFLICT,
        message: 'O bot não pode ser ligado',
        details: { codigo: 'BOT_NAO_PODE_LIGAR', bloqueios: 1, casosDeOuroReprovados: [] },
      }),
    );

    const resposta = await app.inject({ method: 'PUT', url: URL, payload: { ligado: true } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(resposta.json().error.details).toMatchObject({ codigo: 'BOT_NAO_PODE_LIGAR' });
  });
});
