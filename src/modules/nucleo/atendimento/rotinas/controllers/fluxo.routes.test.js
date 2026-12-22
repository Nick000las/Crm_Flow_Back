/**
 * @file Testes de rota do canvas, do rascunho e da publicação da rotina e dos gatilhos (S3-E04):
 * só o DONO, corpo estrito e delegação com o tenant e o usuário do token.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarRotasDoRascunhoDosGatilhos } from '../../gatilhos-de-etapa/controllers/rascunho-dos-gatilhos.controller.js';
import * as gatilhos from '../../gatilhos-de-etapa/services/rascunho-dos-gatilhos.service.js';
import * as rotinas from '../services/rascunhos.service.js';
import { registrarRotasDoFluxo } from './fluxo.controller.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/rascunhos.service.js');
vi.mock('../../gatilhos-de-etapa/services/rascunho-dos-gatilhos.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const ID = '00000000-0000-4000-8000-0000000000b1';
const BASE = '/atendimento/configuracao';
const ROTINA = `${BASE}/rotinas/${ID}`;
const ETAPAS = `${BASE}/gatilhos-de-etapa`;

const VERSAO = 2;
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
  registrarRotasDoFluxo(app);
  registrarRotasDoRascunhoDosGatilhos(app);
  await app.ready();
});

const ROTAS = [
  ['GET', `${BASE}/rotinas/catalogo-do-fluxo`],
  ['POST', `${BASE}/rotinas/fluxo/previa`],
  ['POST', `${ROTINA}/converter`],
  ['GET', `${ROTINA}/rascunho`],
  ['PUT', `${ROTINA}/rascunho`],
  ['DELETE', `${ROTINA}/rascunho`],
  ['POST', `${ROTINA}/publicar`],
  ['GET', `${ETAPAS}/rascunho`],
  ['PUT', `${ETAPAS}/rascunho`],
  ['DELETE', `${ETAPAS}/rascunho`],
  ['POST', `${ETAPAS}/publicar`],
];

const chamar = (method, url, payload, headers) => app.inject({ method, url, payload, headers });

describe('papel: só o DONO', () => {
  it.each(ROTAS)('%s %s para OPERADOR ou MASTER → 403', async (method, url) => {
    for (const papel of ['OPERADOR', 'MASTER']) {
      const resposta = await chamar(method, url, undefined, { 'x-papel': papel });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    for (const fn of [...Object.values(rotinas), ...Object.values(gatilhos)]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });
});

describe('rotina', () => {
  it('catálogo e prévia usam o tenant do token', async () => {
    await chamar('GET', `${BASE}/rotinas/catalogo-do-fluxo`);
    await chamar('POST', `${BASE}/rotinas/fluxo/previa`, { grafo: { esquema: 1 } });

    expect(rotinas.obterCatalogoParaOCanvas).toHaveBeenCalledWith(TENANT);
    expect(rotinas.previaDoFluxo).toHaveBeenCalledWith(TENANT, { esquema: 1 });
  });

  it('converter, salvar e publicar levam o usuário do token', async () => {
    rotinas.publicarRascunho.mockResolvedValue({ rotina: { versao: VERSAO } });

    await chamar('POST', `${ROTINA}/converter`, { modo: 'simples' });
    await chamar('PUT', `${ROTINA}/rascunho`, { grafo: {}, revisao: 0 });
    await chamar('POST', `${ROTINA}/publicar`, { revisao: 1 });

    expect(rotinas.converterRotina).toHaveBeenCalledWith(
      { tenantId: TENANT, usuarioId: USUARIO },
      ID,
      'simples',
    );

    expect(rotinas.salvarRascunho).toHaveBeenCalledWith(TENANT, ID, {
      grafo: {},
      revisao: 0,
      usuarioId: USUARIO,
    });

    expect(rotinas.publicarRascunho).toHaveBeenCalledWith(TENANT, ID, {
      revisao: 1,
      confirmarAvisos: false,
      usuarioId: USUARIO,
    });
  });

  it.each([
    ['PUT', `${ROTINA}/rascunho`, { revisao: 0 }],
    ['PUT', `${ROTINA}/rascunho`, { grafo: {}, conteudo: {}, revisao: 0 }],
    ['PUT', `${ROTINA}/rascunho`, { grafo: {} }],
    ['PUT', `${ROTINA}/rascunho`, { grafo: {}, revisao: 0, tenantId: TENANT }],
    ['POST', `${ROTINA}/converter`, { modo: 'outro' }],
    ['POST', `${ROTINA}/publicar`, {}],
    ['PUT', `${ETAPAS}/rascunho`, { etapas: [] }],
    ['POST', `${ETAPAS}/publicar`, { revisao: 1, etapas: [] }],
  ])('corpo inválido: %s %s %j → 400', async (method, url, payload) => {
    const resposta = await chamar(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});

describe('gatilhos', () => {
  it('salva, descarta e publica com o ator do token', async () => {
    gatilhos.publicarRascunhoDosGatilhos.mockResolvedValue({ gatilhos: { versao: 1 } });

    await chamar('PUT', `${ETAPAS}/rascunho`, { etapas: [], revisao: 0 });
    await chamar('DELETE', `${ETAPAS}/rascunho`);
    await chamar('POST', `${ETAPAS}/publicar`, { revisao: 1, confirmarAvisos: true });

    expect(gatilhos.salvarRascunhoDosGatilhos).toHaveBeenCalledWith(TENANT, {
      etapas: [],
      revisao: 0,
      usuarioId: USUARIO,
    });

    expect(gatilhos.descartarRascunhoDosGatilhos).toHaveBeenCalledWith(TENANT);

    expect(gatilhos.publicarRascunhoDosGatilhos).toHaveBeenCalledWith(
      { tenantId: TENANT, usuarioId: USUARIO, papel: 'DONO', origem: 'usuario' },
      { revisao: 1, confirmarAvisos: true },
    );
  });
});
