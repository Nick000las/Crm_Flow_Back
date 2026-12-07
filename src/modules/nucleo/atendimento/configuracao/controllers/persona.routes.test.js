/**
 * @file Testes de rota do tom e do nome do assistente (S1-G04): papel, validação e delegação ao service.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { registrarConfiguracao } from '../registro.js';
import { definirPersona, obterPersona } from '../services/persona.service.js';

/**
 * Rotas da persona com um Fastify mínimo (o contexto do ator vem do cabeçalho `x-papel`; ausente
 * = DONO; `x-sem-contexto` = sem login). A flag `atendimento.ia` é coberta pelo gate, aqui mockado.
 */

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/persona.service.js', () => ({
  obterPersona: vi.fn(),
  definirPersona: vi.fn(),
}));

vi.mock('../services/bot.service.js', () => ({
  obterConfiguracaoDoBot: vi.fn(),
  definirBotGeral: vi.fn(),
  definirBotDoCanal: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const URL = '/atendimento/configuracao/persona';
const LIMITE_DO_NOME = 40;
const NOME_NUMERICO = 12;
const PERSONA = {
  nomeAssistente: 'Luna',
  tom: 'formal',
  limiteDoNome: LIMITE_DO_NOME,
  tons: ['formal', 'neutro', 'descontraido'],
};

let app;

/** @param {string} papel */
const comPapel = (papel) => ({ 'x-papel': papel });

beforeEach(async () => {
  vi.clearAllMocks();
  obterPersona.mockResolvedValue(PERSONA);
  definirPersona.mockResolvedValue(PERSONA);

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
  it('DONO e MASTER leem e gravam', async () => {
    for (const papel of ['DONO', 'MASTER']) {
      const leitura = await app.inject({ method: 'GET', url: URL, headers: comPapel(papel) });

      expect(leitura.statusCode).toBe(HTTP_STATUS.OK);

      const gravacao = await app.inject({
        method: 'PUT',
        url: URL,
        headers: comPapel(papel),
        payload: { nomeAssistente: 'Luna', tom: 'formal' },
      });

      expect(gravacao.statusCode).toBe(HTTP_STATUS.OK);
    }
  });

  it('OPERADOR → 403 FORBIDDEN, sem tocar o service', async () => {
    for (const [method, payload] of [
      ['GET', undefined],
      ['PUT', { nomeAssistente: 'Luna', tom: 'formal' }],
    ]) {
      const resposta = await app.inject({
        method,
        url: URL,
        headers: comPapel('OPERADOR'),
        payload,
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    }

    expect(obterPersona).not.toHaveBeenCalled();
    expect(definirPersona).not.toHaveBeenCalled();
  });

  it('sem contexto de login → 403', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: URL,
      headers: { 'x-sem-contexto': '1' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(obterPersona).not.toHaveBeenCalled();
  });
});

describe('leitura', () => {
  it('GET devolve nome, tom e as opções do tenant do ator', async () => {
    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual(PERSONA);
    expect(obterPersona).toHaveBeenCalledWith(TENANT);
  });
});

describe('gravação', () => {
  it('PUT grava com o usuário como autor', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: URL,
      payload: { nomeAssistente: 'Luna', tom: 'formal' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(definirPersona).toHaveBeenCalledWith(TENANT, {
      nomeAssistente: 'Luna',
      tom: 'formal',
      usuarioId: USUARIO,
    });
  });

  it.each([
    ['nome ausente', { tom: 'formal' }],
    ['nome como número', { nomeAssistente: NOME_NUMERICO, tom: 'formal' }],
    ['tom fora da lista', { nomeAssistente: 'Luna', tom: 'amigavel' }],
    ['tom ausente', { nomeAssistente: 'Luna' }],
    ['campo desconhecido', { nomeAssistente: 'Luna', tom: 'formal', tenantId: TENANT }],
  ])('%s → 400 e nada gravado', async (_nome, payload) => {
    const resposta = await app.inject({ method: 'PUT', url: URL, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(definirPersona).not.toHaveBeenCalled();
  });
});
