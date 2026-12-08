/**
 * @file Testes de rota do envio de template pelo inbox (S1-F04): papel, validação e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarEnvio } from '../registro.js';
import {
  enviarTemplatePeloInbox,
  listarTemplatesDaConversa,
  previaDoTemplate,
} from '../services/envio-template.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/envio-template.service.js', () => ({
  enviarTemplatePeloInbox: vi.fn(),
  listarTemplatesDaConversa: vi.fn(),
  previaDoTemplate: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000c2';
const TEMPLATE = '00000000-0000-4000-8000-0000000000d1';
const BASE = `/atendimento/conversas/${CONVERSA}/templates`;
const ENVIAR = `${BASE}/${TEMPLATE}/enviar`;
const ATOR = { tenantId: TENANT, usuarioId: USUARIO, papel: 'OPERADOR' };

let app;

beforeEach(async () => {
  vi.clearAllMocks();
  listarTemplatesDaConversa.mockResolvedValue([]);
  previaDoTemplate.mockResolvedValue({ categoria: 'utility', valores: {}, pendentes: [] });
  enviarTemplatePeloInbox.mockResolvedValue({ mensagemId: 'm1', erroCodigo: null });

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

describe('template pelo inbox', () => {
  it.each(['MASTER', 'BOT'])('%s não lista, não vê prévia e não envia: 403', async (papel) => {
    const headers = { 'x-papel': papel };
    const respostas = await Promise.all([
      app.inject({ method: 'GET', url: BASE, headers }),
      app.inject({ method: 'GET', url: `${BASE}/${TEMPLATE}/previa`, headers }),
      app.inject({ method: 'POST', url: ENVIAR, headers, payload: {} }),
    ]);

    expect(respostas.map((r) => r.statusCode)).toEqual(respostas.map(() => HTTP_STATUS.FORBIDDEN));
    expect(enviarTemplatePeloInbox).not.toHaveBeenCalled();
  });

  it('lista e prévia usam o ator do login', async () => {
    await app.inject({ method: 'GET', url: BASE });
    await app.inject({ method: 'GET', url: `${BASE}/${TEMPLATE}/previa` });

    expect(listarTemplatesDaConversa).toHaveBeenCalledWith(ATOR, CONVERSA);

    expect(previaDoTemplate).toHaveBeenCalledWith(ATOR, {
      conversaId: CONVERSA,
      templateId: TEMPLATE,
    });
  });

  it('envia com os valores digitados: 201', async () => {
    const payload = { valoresManuais: { 1: 'Ana' }, valoresDosBotoes: { 0: 'abc' } };
    const resposta = await app.inject({ method: 'POST', url: ENVIAR, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(resposta.json().data).toEqual({ mensagemId: 'm1', erroCodigo: null, erroMotivo: null });

    expect(enviarTemplatePeloInbox).toHaveBeenCalledWith(ATOR, {
      conversaId: CONVERSA,
      templateId: TEMPLATE,
      ...payload,
    });
  });

  it.each([
    ['texto livre no corpo', { textoRenderizado: 'oi' }],
    ['categoria no corpo', { categoria: 'utility' }],
    ['posição que não é número', { valoresManuais: { nome: 'x' } }],
  ])('%s → 400', async (_nome, payload) => {
    const resposta = await app.inject({ method: 'POST', url: ENVIAR, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(enviarTemplatePeloInbox).not.toHaveBeenCalled();
  });
});
