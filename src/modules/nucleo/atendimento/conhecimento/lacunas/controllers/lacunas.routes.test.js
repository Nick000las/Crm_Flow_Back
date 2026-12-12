/**
 * @file Testes de rota das perguntas sem resposta (S2-C06): só o DONO (nem o MASTER nem o
 * OPERADOR), flag, validação e as três decisões. Os services são dublês.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { URL_BASE_DAS_LACUNAS } from '../constants.js';
import { registrarLacunas } from '../registro.js';

const mocks = vi.hoisted(() => ({
  flagLigada: { valor: true },
  listarLacunas: vi.fn(),
  decidirLacunaDoDono: vi.fn(),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {
    if (!mocks.flagLigada.valor) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FEATURE_NOT_ENABLED,
        message: 'Recurso desligado',
      });
    }
  }),
}));

vi.mock('../services/lacunas.service.js', () => ({
  listarLacunas: mocks.listarLacunas,
  decidirLacunaDoDono: mocks.decidirLacunaDoDono,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const RETENCAO = 90;
const LACUNA = '00000000-0000-4000-8000-0000000000a1';

let app;

const chamar = (method, url, papel = 'DONO') =>
  app.inject({ method, url: `${URL_BASE_DAS_LACUNAS}${url}`, headers: { 'x-papel': papel } });

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.flagLigada.valor = true;
  mocks.listarLacunas.mockResolvedValue({ itens: [], resumo: {}, retencaoDias: RETENCAO });
  mocks.decidirLacunaDoDono.mockResolvedValue({ id: LACUNA, situacao: 'ignorada' });

  await app?.close();
  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = { tenantId: TENANT, userId: 'u1', role: req.headers['x-papel'] ?? 'DONO' };
  });

  registerErrorHandlers(app);
  registrarLacunas(app);
  await app.ready();
});

describe('acesso', () => {
  it.each([
    ['GET', ''],
    ['POST', `/${LACUNA}/ignorar`],
    ['POST', `/${LACUNA}/resolver`],
    ['POST', `/${LACUNA}/reabrir`],
  ])('%s %s: MASTER e OPERADOR recebem 403', async (metodo, url) => {
    for (const papel of ['MASTER', 'OPERADOR']) {
      expect((await chamar(metodo, url, papel)).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(mocks.listarLacunas).not.toHaveBeenCalled();
    expect(mocks.decidirLacunaDoDono).not.toHaveBeenCalled();
  });

  it('flag desligada: 403', async () => {
    mocks.flagLigada.valor = false;

    expect((await chamar('GET', '')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });
});

describe('lista', () => {
  it('o DONO lista as abertas por padrão', async () => {
    expect((await chamar('GET', '')).statusCode).toBe(HTTP_STATUS.OK);
    expect(mocks.listarLacunas).toHaveBeenCalledWith(TENANT, { situacao: 'aberta' });
  });

  it('filtra por situação e recusa situação inválida', async () => {
    await chamar('GET', '?situacao=resolvida');

    expect(mocks.listarLacunas).toHaveBeenCalledWith(TENANT, { situacao: 'resolvida' });
    expect((await chamar('GET', '?situacao=qualquer')).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});

describe('decisões', () => {
  it.each([
    ['ignorar', 'ignorada'],
    ['resolver', 'resolvida'],
    ['reabrir', 'aberta'],
  ])('POST /:id/%s grava a situação %s com o usuário', async (acao, situacao) => {
    expect((await chamar('POST', `/${LACUNA}/${acao}`)).statusCode).toBe(HTTP_STATUS.OK);

    expect(mocks.decidirLacunaDoDono).toHaveBeenCalledWith(TENANT, LACUNA, {
      situacao,
      usuarioId: 'u1',
    });
  });

  it('id inválido: 400, sem tocar no service', async () => {
    expect((await chamar('POST', '/nao-e-uuid/ignorar')).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(mocks.decidirLacunaDoDono).not.toHaveBeenCalled();
  });
});
