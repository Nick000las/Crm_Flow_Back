/* eslint-disable no-magic-numbers -- limites, códigos HTTP e horários literais nos casos */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  agendarPelaEquipe,
  cancelarPelaEquipe,
  listarReservasDaPessoa,
  remarcarPelaEquipe,
} from '../services/reservas-da-equipe.service.js';

/**
 * Rotas das reservas da equipe (S2-B08): flag, papel, validação na borda e o autor que chega ao
 * service. Service mockado: a regra tem teste de banco.
 */

const findManyModulos = vi.fn();
const findManyFeatures = vi.fn();

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(() => ({
    tenantModule: { findMany: findManyModulos },
    tenantModuleFeature: { findMany: findManyFeatures },
  })),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('../services/reservas-da-equipe.service.js', () => ({
  listarReservasDaPessoa: vi.fn(),
  agendarPelaEquipe: vi.fn(),
  cancelarPelaEquipe: vi.fn(),
  remarcarPelaEquipe: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const PESSOA = '00000000-0000-0000-0000-0000000000a1';
const RECURSO = '00000000-0000-0000-0000-0000000000b1';
const SERVICO = '00000000-0000-0000-0000-0000000000c1';
const RESERVA = '00000000-0000-0000-0000-0000000000d1';
const CORPO = {
  pessoaId: PESSOA,
  recursoId: RECURSO,
  servicoId: SERVICO,
  inicio: '2030-01-10T15:00:00Z',
};

let app;
let tokenOperador;

const autorizado = () => ({ authorization: `Bearer ${tokenOperador}` });

beforeAll(async () => {
  app = await buildApp({
    config: loadEnv({
      NODE_ENV: 'test',
      CORS_ORIGIN: 'http://localhost:5173',
      JWT_SECRET: 'access-secret-with-at-least-32-characters',
      JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    }),
    logger: false,
  });

  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-op', role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyFeatures.mockResolvedValue([{ featureKey: 'agenda.base' }]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'agenda' }]);

  listarReservasDaPessoa.mockResolvedValue({
    fuso: 'America/Sao_Paulo',
    proximas: [],
    passadas: [],
  });

  agendarPelaEquipe.mockResolvedValue({ reserva: { id: RESERVA }, criada: true });
  cancelarPelaEquipe.mockResolvedValue({ reserva: { id: RESERVA }, mudou: true });
  remarcarPelaEquipe.mockResolvedValue({ reserva: { id: RESERVA }, mudou: true });
});

describe('rotas de reserva da equipe (S2-B08)', () => {
  it('sem a flag agenda.base: 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await app.inject({
      method: 'GET',
      url: `/agenda/pessoas/${PESSOA}/reservas`,
      headers: autorizado(),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(listarReservasDaPessoa).not.toHaveBeenCalled();
  });

  it('lista com o papel do token e o limite da query', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: `/agenda/pessoas/${PESSOA}/reservas?limite=5`,
      headers: autorizado(),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(listarReservasDaPessoa).toHaveBeenCalledWith(TENANT, PESSOA, {
      papel: 'OPERADOR',
      limite: 5,
    });
  });

  it('limite fora da faixa e id inválido: 400', async () => {
    const limite = await app.inject({
      method: 'GET',
      url: `/agenda/pessoas/${PESSOA}/reservas?limite=500`,
      headers: autorizado(),
    });
    const id = await app.inject({
      method: 'GET',
      url: '/agenda/pessoas/abc/reservas',
      headers: autorizado(),
    });

    expect(limite.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(id.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('agenda com o autor do token (201); repetição (200); campo a mais e início sem fuso: 400', async () => {
    const criada = await app.inject({
      method: 'POST',
      url: '/agenda/reservas',
      headers: autorizado(),
      payload: CORPO,
    });

    expect(criada.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(agendarPelaEquipe).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ pessoaId: PESSOA, inicio: new Date('2030-01-10T15:00:00Z') }),
      { usuarioId: 'u-op', papel: 'OPERADOR' },
    );

    agendarPelaEquipe.mockResolvedValue({ reserva: { id: RESERVA }, criada: false });

    const repetida = await app.inject({
      method: 'POST',
      url: '/agenda/reservas',
      headers: autorizado(),
      payload: CORPO,
    });

    expect(repetida.statusCode).toBe(HTTP_STATUS.OK);

    for (const extra of [{ estado: 'pendente_confirmacao' }, { inicio: '2030-01-10T15:00' }]) {
      const ruim = await app.inject({
        method: 'POST',
        url: '/agenda/reservas',
        headers: autorizado(),
        payload: { ...CORPO, ...extra },
      });

      expect(ruim.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    }
  });

  it('cancela e remarca com o autor do token', async () => {
    const cancelada = await app.inject({
      method: 'POST',
      url: `/agenda/reservas/${RESERVA}/cancelar`,
      headers: autorizado(),
    });

    expect(cancelada.statusCode).toBe(HTTP_STATUS.OK);

    expect(cancelarPelaEquipe).toHaveBeenCalledWith(TENANT, RESERVA, {
      usuarioId: 'u-op',
      papel: 'OPERADOR',
    });

    const remarcada = await app.inject({
      method: 'POST',
      url: `/agenda/reservas/${RESERVA}/remarcar`,
      headers: autorizado(),
      payload: { inicio: '2030-01-11T15:00:00Z' },
    });

    expect(remarcada.statusCode).toBe(HTTP_STATUS.OK);

    const semInicio = await app.inject({
      method: 'POST',
      url: `/agenda/reservas/${RESERVA}/remarcar`,
      headers: autorizado(),
      payload: {},
    });

    expect(semInicio.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});
