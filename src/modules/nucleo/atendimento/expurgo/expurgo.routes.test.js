/**
 * @file Rotas e regra do expurgo (S3-F03): papéis, corpo, simulação obrigatória e prazo sugerido.
 */
/* eslint-disable no-magic-numbers -- prazos, tetos e contagens dos casos de teste */
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { simularExpurgo } from '../adapters/retencao.repository.js';
import {
  gravarConfig,
  gravarSimulacao,
  lerConfig,
  lerPrazoSugerido,
  listarExecucoes,
} from './adapters/expurgo.repository.js';
import { registrarExpurgo } from './registro.js';
import { exigeSimulacao, prazoSugerido } from './services/expurgo.service.js';

vi.mock('../adapters/retencao.repository.js');
vi.mock('./adapters/expurgo.repository.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const URL = '/atendimento/expurgo';
const PRAZOS = { mesesConversa: 12, mesesMidia: 6 };
const CONTAGENS = { conversas: 1, mensagens: 2, midias: 3, contatos: 1, maisAntigaEm: null };
const LIGADO_12_6 = {
  ligado: true,
  ...PRAZOS,
  simuladaEm: null,
  simuladaMesesConversa: null,
  simuladaMesesMidia: null,
};

let app;

beforeEach(async () => {
  vi.resetAllMocks();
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
  registrarExpurgo(app);
  lerConfig.mockResolvedValue(null);
  lerPrazoSugerido.mockResolvedValue(null);
  listarExecucoes.mockResolvedValue([]);
  simularExpurgo.mockResolvedValue(CONTAGENS);
  await app.ready();
});

afterEach(() => app.close());

const pedir = (method, url, payload, papel = 'DONO') =>
  app.inject({ method, url, payload, headers: { 'x-papel': papel } });

describe('papéis', () => {
  it('MASTER só lê; OPERADOR não entra', async () => {
    for (const url of [URL, `${URL}/execucoes`]) {
      expect((await pedir('GET', url, undefined, 'MASTER')).statusCode).toBe(HTTP_STATUS.OK);

      expect((await pedir('GET', url, undefined, 'OPERADOR')).statusCode).toBe(
        HTTP_STATUS.FORBIDDEN,
      );
    }

    for (const papel of ['MASTER', 'OPERADOR']) {
      expect((await pedir('PUT', URL, { ligado: false, ...PRAZOS }, papel)).statusCode).toBe(
        HTTP_STATUS.FORBIDDEN,
      );

      expect((await pedir('POST', `${URL}/simular`, PRAZOS, papel)).statusCode).toBe(
        HTTP_STATUS.FORBIDDEN,
      );
    }

    expect(gravarConfig).not.toHaveBeenCalled();
    expect(simularExpurgo).not.toHaveBeenCalled();
  });
});

describe('GET, simular e PUT', () => {
  it('empresa nova: desligado, com 18 meses', async () => {
    expect((await pedir('GET', URL)).json().data).toEqual({
      ligado: false,
      mesesConversa: 18,
      mesesMidia: 18,
      simulacao: null,
      limites: { minimo: 1, maximo: 600 },
    });
  });

  it('simular devolve as contagens e guarda os prazos simulados', async () => {
    const resposta = await pedir('POST', `${URL}/simular`, PRAZOS);

    expect(resposta.json().data).toEqual(CONTAGENS);
    expect(gravarSimulacao).toHaveBeenCalledWith(TENANT, { ...PRAZOS, padrao: 18 });
  });

  it('ligar sem simulação: 409 com o campo `simulacao`', async () => {
    gravarConfig.mockImplementation(async (_t, _n, podeGravar) => podeGravar(null));

    const resposta = await pedir('PUT', URL, { ligado: true, ...PRAZOS });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(resposta.body).toContain('simulacao');
  });

  it.each([
    [{ ligado: true, mesesConversa: 6, mesesMidia: 12 }],
    [{ ligado: true, mesesConversa: 0, mesesMidia: 0 }],
    [{ ligado: true, mesesConversa: 601, mesesMidia: 6 }],
    [{ ligado: true, mesesConversa: 1.5, mesesMidia: 1 }],
    [{ ligado: 'sim', ...PRAZOS }],
    [{ ligado: true, ...PRAZOS, tenantId: TENANT }],
    [{ ligado: true }],
  ])('corpo inválido %j → 400', async (payload) => {
    expect((await pedir('PUT', URL, payload)).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(gravarConfig).not.toHaveBeenCalled();
  });
});

describe('exigeSimulacao', () => {
  const simulada = (mesesConversa, mesesMidia) => ({
    simuladaMesesConversa: mesesConversa,
    simuladaMesesMidia: mesesMidia,
  });

  it.each([
    ['ligar sem nada', null, { ligado: true, ...PRAZOS }, true],
    [
      'ligar com outra simulação',
      { ...LIGADO_12_6, ligado: false, ...simulada(12, 12) },
      { ligado: true, ...PRAZOS },
      true,
    ],
    [
      'ligar com a mesma simulação',
      { ...LIGADO_12_6, ligado: false, ...simulada(12, 6) },
      { ligado: true, ...PRAZOS },
      false,
    ],
    ['encurtar a conversa', LIGADO_12_6, { ligado: true, mesesConversa: 11, mesesMidia: 6 }, true],
    ['encurtar só a mídia', LIGADO_12_6, { ligado: true, mesesConversa: 12, mesesMidia: 5 }, true],
    [
      'encurtar já simulado',
      { ...LIGADO_12_6, ...simulada(12, 5) },
      { ligado: true, mesesConversa: 12, mesesMidia: 5 },
      false,
    ],
    ['alongar', LIGADO_12_6, { ligado: true, mesesConversa: 24, mesesMidia: 6 }, false],
    ['desligar encurtando', LIGADO_12_6, { ligado: false, mesesConversa: 1, mesesMidia: 1 }, false],
  ])('%s', (_caso, atual, nova, esperado) => {
    expect(exigeSimulacao(atual, nova)).toBe(esperado);
  });
});

describe('prazoSugerido', () => {
  it('o da plataforma dentro dos limites; inválido vale 18', () => {
    expect([null, 0, -3, 1.5, 6, 9999].map(prazoSugerido)).toEqual([18, 18, 18, 18, 6, 600]);
  });
});
