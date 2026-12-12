/* eslint-disable no-magic-numbers -- corpo das requisições com centavos e versões literais */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  criarNovaVersao,
  criarOrcamento,
  editarOrcamento,
  listarOrcamentos,
  mudarSituacaoDoOrcamento,
} from '../services/orcamentos.service.js';

/**
 * Rotas dos orçamentos (S2-D02): flag, validação na borda (total do cliente recusado, versão
 * obrigatória) e o autor que chega ao service. Service mockado: a regra tem teste de banco.
 */

const findManyModulos = vi.fn();
const findManyFeatures = vi.fn();

vi.mock('../adapters/crm-pipelines.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  buscarPipelinesOcultos: vi.fn().mockResolvedValue([]),
}));

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(() => ({
    tenantModule: { findMany: findManyModulos },
    tenantModuleFeature: { findMany: findManyFeatures },
  })),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('../services/orcamentos.service.js', () => ({
  listarOrcamentos: vi.fn(),
  obterOrcamento: vi.fn(),
  criarOrcamento: vi.fn(),
  editarOrcamento: vi.fn(),
  excluirOrcamento: vi.fn(),
  mudarSituacaoDoOrcamento: vi.fn(),
  criarNovaVersao: vi.fn(),
  listarHistorico: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const NEGOCIO = '00000000-0000-0000-0000-0000000000d1';
const ORCAMENTO = '00000000-0000-0000-0000-0000000000e1';
const BASE = `/crm/oportunidades/${NEGOCIO}/orcamentos`;
const CORPO = {
  itens: [{ nome: 'Consulta', quantidade: 1, precoUnitarioCentavos: 10_000 }],
  validade: '2026-12-31',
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
  findManyFeatures.mockResolvedValue([{ featureKey: 'crm.orcamentos' }]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);
  listarOrcamentos.mockResolvedValue({ itens: [] });
  criarOrcamento.mockResolvedValue({ id: ORCAMENTO });
  editarOrcamento.mockResolvedValue({ id: ORCAMENTO });
  mudarSituacaoDoOrcamento.mockResolvedValue({ id: ORCAMENTO });
  criarNovaVersao.mockResolvedValue({ id: ORCAMENTO });
});

describe('rotas de orçamento (S2-D02)', () => {
  it('sem a flag crm.orcamentos: 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await app.inject({ method: 'GET', url: BASE, headers: autorizado() });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(listarOrcamentos).not.toHaveBeenCalled();
  });

  it('lista com o papel do token', async () => {
    const resposta = await app.inject({ method: 'GET', url: BASE, headers: autorizado() });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(listarOrcamentos).toHaveBeenCalledWith(TENANT, NEGOCIO, { papel: 'OPERADOR' });
  });

  it('cria com o autor do token; total vindo do cliente é 400', async () => {
    const criado = await app.inject({
      method: 'POST',
      url: BASE,
      headers: autorizado(),
      payload: CORPO,
    });

    expect(criado.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(criarOrcamento).toHaveBeenCalledWith(
      TENANT,
      NEGOCIO,
      expect.objectContaining({ descontoGeralPercentual: 0, excederTeto: false }),
      { usuarioId: 'u-op', papel: 'OPERADOR' },
    );

    const comTotal = await app.inject({
      method: 'POST',
      url: BASE,
      headers: autorizado(),
      payload: { ...CORPO, totalCentavos: 1 },
    });

    expect(comTotal.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(criarOrcamento).toHaveBeenCalledTimes(1);
  });

  it('editar exige a versão; situação só enviado, aceito ou recusado', async () => {
    const semVersao = await app.inject({
      method: 'PUT',
      url: `${BASE}/${ORCAMENTO}`,
      headers: autorizado(),
      payload: CORPO,
    });

    expect(semVersao.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);

    const editado = await app.inject({
      method: 'PUT',
      url: `${BASE}/${ORCAMENTO}`,
      headers: autorizado(),
      payload: { ...CORPO, versao: 3 },
    });

    expect(editado.statusCode).toBe(HTTP_STATUS.OK);

    expect(editarOrcamento).toHaveBeenCalledWith(
      TENANT,
      { dealId: NEGOCIO, orcamentoId: ORCAMENTO },
      expect.objectContaining({ versao: 3 }),
      { usuarioId: 'u-op', papel: 'OPERADOR' },
    );

    const invalida = await app.inject({
      method: 'POST',
      url: `${BASE}/${ORCAMENTO}/situacao`,
      headers: autorizado(),
      payload: { situacao: 'expirado', versao: 1 },
    });

    expect(invalida.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(mudarSituacaoDoOrcamento).not.toHaveBeenCalled();
  });

  it('nova versão aceita corpo vazio', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: `${BASE}/${ORCAMENTO}/nova-versao`,
      headers: autorizado(),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(criarNovaVersao).toHaveBeenCalledWith(
      TENANT,
      { dealId: NEGOCIO, orcamentoId: ORCAMENTO },
      { usuarioId: 'u-op', papel: 'OPERADOR', excederTeto: false },
    );
  });
});
