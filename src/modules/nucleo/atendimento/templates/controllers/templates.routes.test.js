/**
 * @file Testes de rota dos templates (S1-F01): papel, validação e delegação ao service.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { registrarTemplates } from '../registro.js';
import {
  criarRascunho,
  editarRascunho,
  enviarParaAprovacao,
  excluirRascunhoDoTenant,
  lerTemplate,
  listarTemplatesDoTenant,
} from '../services/templates.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/templates.service.js', () => ({
  criarRascunho: vi.fn(),
  editarRascunho: vi.fn(),
  enviarParaAprovacao: vi.fn(),
  excluirRascunhoDoTenant: vi.fn(),
  lerTemplate: vi.fn(),
  listarTemplatesDoTenant: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const TEMPLATE = '00000000-0000-4000-8000-0000000000d1';
const URL = '/atendimento/templates';
const CORPO_VALIDO = {
  canalId: CANAL,
  nome: 'pedido_ok',
  categoria: 'utility',
  corpo: 'Seu pedido foi confirmado.',
};

let app;

beforeEach(async () => {
  vi.clearAllMocks();

  [
    criarRascunho,
    editarRascunho,
    enviarParaAprovacao,
    excluirRascunhoDoTenant,
    lerTemplate,
  ].forEach((f) => f.mockResolvedValue({ id: TEMPLATE }));

  listarTemplatesDoTenant.mockResolvedValue([]);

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
  registrarTemplates(app);
  await app.ready();
});

describe('papel', () => {
  it.each([
    ['GET', URL],
    ['POST', URL],
    ['PUT', `${URL}/${TEMPLATE}`],
    ['DELETE', `${URL}/${TEMPLATE}`],
    ['POST', `${URL}/${TEMPLATE}/enviar`],
  ])('%s %s para OPERADOR → 403', async (method, url) => {
    const resposta = await app.inject({
      method,
      url,
      headers: { 'x-papel': 'OPERADOR' },
      payload: method === 'GET' ? undefined : CORPO_VALIDO,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(criarRascunho).not.toHaveBeenCalled();
    expect(enviarParaAprovacao).not.toHaveBeenCalled();
  });

  it('MASTER é aceito (mesmo padrão do cadastro de canais)', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: URL,
      headers: { 'x-papel': 'MASTER' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  });
});

describe('rotas', () => {
  it('POST cria (201) com idioma padrão pt_BR e listas vazias', async () => {
    const resposta = await app.inject({ method: 'POST', url: URL, payload: CORPO_VALIDO });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(criarRascunho).toHaveBeenCalledWith(TENANT, USUARIO, {
      ...CORPO_VALIDO,
      idioma: 'pt_BR',
      variaveis: [],
      botoes: [],
    });
  });

  it.each([
    { ...CORPO_VALIDO, nome: 'Nome Inválido' },
    { ...CORPO_VALIDO, categoria: 'outra' },
    { ...CORPO_VALIDO, canalId: 'x' },
    { ...CORPO_VALIDO, extra: 1 },
    { ...CORPO_VALIDO, botoes: [{ tipo: 'x', texto: 'a' }] },
  ])('POST com corpo inválido → 400', async (payload) => {
    const resposta = await app.inject({ method: 'POST', url: URL, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(criarRascunho).not.toHaveBeenCalled();
  });

  it('PUT sem campo → 400; com campo delega', async () => {
    expect(
      (await app.inject({ method: 'PUT', url: `${URL}/${TEMPLATE}`, payload: {} })).statusCode,
    ).toBe(HTTP_STATUS.BAD_REQUEST);

    await app.inject({ method: 'PUT', url: `${URL}/${TEMPLATE}`, payload: { corpo: 'Novo' } });

    expect(editarRascunho).toHaveBeenCalledWith(TENANT, TEMPLATE, { corpo: 'Novo' });
  });

  it('GET lista com filtros, GET lê, DELETE exclui, POST /enviar envia', async () => {
    await app.inject({ method: 'GET', url: `${URL}?canalId=${CANAL}&estado=aprovado` });
    await app.inject({ method: 'GET', url: `${URL}/${TEMPLATE}` });
    await app.inject({ method: 'DELETE', url: `${URL}/${TEMPLATE}` });
    await app.inject({ method: 'POST', url: `${URL}/${TEMPLATE}/enviar` });

    expect(listarTemplatesDoTenant).toHaveBeenCalledWith(TENANT, {
      canalId: CANAL,
      estado: 'aprovado',
    });

    expect(lerTemplate).toHaveBeenCalledWith(TENANT, TEMPLATE);
    expect(excluirRascunhoDoTenant).toHaveBeenCalledWith(TENANT, TEMPLATE);
    expect(enviarParaAprovacao).toHaveBeenCalledWith(TENANT, TEMPLATE);
  });

  it('id que não é uuid → 400', async () => {
    expect((await app.inject({ method: 'GET', url: `${URL}/abc` })).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );
  });
});
