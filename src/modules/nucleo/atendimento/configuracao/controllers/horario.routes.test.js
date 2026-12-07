/**
 * @file Testes de rota do horário e dos feriados (S1-G05): papel, formato e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarConfiguracao } from '../registro.js';
import {
  definirFeriados,
  definirHorarioSemanal,
  obterHorarioParaEdicao,
} from '../services/horario.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/horario.service.js', () => ({
  definirFeriados: vi.fn(),
  definirHorarioSemanal: vi.fn(),
  obterHorarioParaEdicao: vi.fn(),
}));

vi.mock('../services/bot.service.js', () => ({
  obterConfiguracaoDoBot: vi.fn(),
  definirBotGeral: vi.fn(),
  definirBotDoCanal: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const URL = '/atendimento/configuracao/horario';
const SAIDA = { fuso: 'America/Sao_Paulo', semana: [], feriados: [], limites: {} };

let app;

beforeEach(async () => {
  vi.clearAllMocks();
  obterHorarioParaEdicao.mockResolvedValue(SAIDA);
  definirHorarioSemanal.mockResolvedValue(SAIDA);
  definirFeriados.mockResolvedValue(SAIDA);

  if (app) {
    await app.close();
  }

  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = {
      tenantId: TENANT,
      userId: 'u1',
      role: req.headers['x-papel'] ?? 'DONO',
    };
  });

  registerErrorHandlers(app);
  registrarConfiguracao(app);
  await app.ready();
});

describe('papel', () => {
  it.each([
    ['GET', URL],
    ['PUT', URL],
    ['PUT', `${URL}/feriados`],
  ])('%s %s: operador recebe 403 e o service não é chamado', async (method, url) => {
    const res = await app.inject({ method, url, headers: { 'x-papel': 'OPERADOR' }, payload: {} });

    expect(res.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(obterHorarioParaEdicao).not.toHaveBeenCalled();
    expect(definirHorarioSemanal).not.toHaveBeenCalled();
    expect(definirFeriados).not.toHaveBeenCalled();
  });
});

describe('rotas', () => {
  it('GET devolve o horário do tenant do contexto', async () => {
    const res = await app.inject({ method: 'GET', url: URL });

    expect(res.statusCode).toBe(HTTP_STATUS.OK);
    expect(obterHorarioParaEdicao).toHaveBeenCalledWith(TENANT);
  });

  it('PUT do horário delega a semana', async () => {
    const semana = [{ dia: 1, intervalos: [{ inicio: '08:00', fim: '12:00' }] }];
    const res = await app.inject({ method: 'PUT', url: URL, payload: { semana } });

    expect(res.statusCode).toBe(HTTP_STATUS.OK);
    expect(definirHorarioSemanal).toHaveBeenCalledWith(TENANT, { semana });
  });

  it('PUT dos feriados: repetir assume false', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `${URL}/feriados`,
      payload: { feriados: [{ data: '2026-12-25', nome: 'Natal' }] },
    });

    expect(res.statusCode).toBe(HTTP_STATUS.OK);

    expect(definirFeriados).toHaveBeenCalledWith(TENANT, {
      feriados: [{ data: '2026-12-25', nome: 'Natal', repetir: false }],
    });
  });

  it.each([
    ['sem semana', URL, {}],
    ['campo desconhecido (fuso não se edita aqui)', URL, { semana: [], fuso: 'Asia/Tokyo' }],
    ['feriados sem lista', `${URL}/feriados`, {}],
  ])('corpo inválido (%s): 400 e nada delegado', async (_n, url, payload) => {
    const res = await app.inject({ method: 'PUT', url, payload });

    expect(res.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(definirHorarioSemanal).not.toHaveBeenCalled();
    expect(definirFeriados).not.toHaveBeenCalled();
  });
});
