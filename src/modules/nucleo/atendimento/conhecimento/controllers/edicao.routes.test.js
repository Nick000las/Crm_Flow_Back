/**
 * @file Testes de rota da edição da base de conhecimento: papel, validação de formato e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarConhecimento } from '../registro.js';
import * as service from '../services/edicao.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/edicao.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const ID = '00000000-0000-4000-8000-0000000000f1';
const BASE = '/atendimento/conhecimento';
const FAQ = { pergunta: 'Aceita pix?', resposta: 'Sim.' };
const DADO = { rotulo: 'Endereço', valor: 'Rua A' };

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
  registrarConhecimento(app);
  await app.ready();
});

describe('papel', () => {
  it.each([
    ['GET', BASE, undefined],
    ['POST', `${BASE}/faq`, FAQ],
    ['PUT', `${BASE}/faq/${ID}`, FAQ],
    ['DELETE', `${BASE}/faq/${ID}`, undefined],
    ['POST', `${BASE}/dados-fixos`, DADO],
    ['PUT', `${BASE}/dados-fixos/${ID}`, DADO],
    ['DELETE', `${BASE}/dados-fixos/${ID}`, undefined],
  ])('%s %s para MASTER ou OPERADOR → 403', async (method, url, payload) => {
    for (const papel of ['MASTER', 'OPERADOR']) {
      const resposta = await app.inject({ method, url, headers: { 'x-papel': papel }, payload });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(Object.values(service).some((fn) => fn.mock?.calls.length)).toBe(false);
  });
});

describe('FAQ', () => {
  it('GET devolve a base do tenant do ator', async () => {
    service.obterBaseParaEdicao.mockResolvedValue({ faq: [], dadosFixos: [], limites: {} });

    const resposta = await app.inject({ method: 'GET', url: BASE });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(service.obterBaseParaEdicao).toHaveBeenCalledWith(TENANT);
  });

  it('POST cria com ativo padrão true → 201', async () => {
    service.criarItemDaFaq.mockResolvedValue({ id: ID, ...FAQ, ativo: true });

    const resposta = await app.inject({ method: 'POST', url: `${BASE}/faq`, payload: FAQ });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(service.criarItemDaFaq).toHaveBeenCalledWith(TENANT, { ...FAQ, ativo: true });
  });

  it('PUT e DELETE delegam com tenant e id', async () => {
    service.editarItemDaFaq.mockResolvedValue({ id: ID, ...FAQ, ativo: false });

    await app.inject({
      method: 'PUT',
      url: `${BASE}/faq/${ID}`,
      payload: { ...FAQ, ativo: false },
    });

    const apagada = await app.inject({ method: 'DELETE', url: `${BASE}/faq/${ID}` });

    expect(service.editarItemDaFaq).toHaveBeenCalledWith(TENANT, ID, { ...FAQ, ativo: false });
    expect(service.removerItemDaFaq).toHaveBeenCalledWith(TENANT, ID);
    expect(apagada.statusCode).toBe(HTTP_STATUS.OK);
  });

  it.each([
    ['pergunta ausente', { resposta: 'x' }],
    ['campo desconhecido', { ...FAQ, tenantId: TENANT }],
    ['ativo como texto', { ...FAQ, ativo: 'sim' }],
  ])('%s → 400 e nada gravado', async (_nome, payload) => {
    const resposta = await app.inject({ method: 'POST', url: `${BASE}/faq`, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(service.criarItemDaFaq).not.toHaveBeenCalled();
  });

  it('id que não é UUID → 400', async () => {
    const resposta = await app.inject({ method: 'DELETE', url: `${BASE}/faq/x` });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(service.removerItemDaFaq).not.toHaveBeenCalled();
  });
});

describe('dados fixos', () => {
  it('POST, PUT e DELETE delegam ao service', async () => {
    service.criarDadoFixo.mockResolvedValue({ id: ID, ...DADO });
    service.editarDadoFixo.mockResolvedValue({ id: ID, ...DADO });

    const criado = await app.inject({ method: 'POST', url: `${BASE}/dados-fixos`, payload: DADO });

    await app.inject({ method: 'PUT', url: `${BASE}/dados-fixos/${ID}`, payload: DADO });
    await app.inject({ method: 'DELETE', url: `${BASE}/dados-fixos/${ID}` });

    expect(criado.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(service.criarDadoFixo).toHaveBeenCalledWith(TENANT, DADO);
    expect(service.editarDadoFixo).toHaveBeenCalledWith(TENANT, ID, DADO);
    expect(service.removerDadoFixo).toHaveBeenCalledWith(TENANT, ID);
  });

  it('valor ausente → 400', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: `${BASE}/dados-fixos`,
      payload: { rotulo: 'x' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(service.criarDadoFixo).not.toHaveBeenCalled();
  });
});
