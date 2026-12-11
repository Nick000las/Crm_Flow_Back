import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { loadEnv } from '#core/config/env.js';
import {
  listarPagamentosAdmin,
  listarPagamentosDoTenant,
  registrarPagamentoManual,
} from '#core/tenant/cobranca.js';
import { TenantManagement } from '#core/tenant/management.js';
import {
  FUSO_HORARIO_PADRAO,
  HTTP_STATUS,
  MOTIVO_ALTERACAO_TENANT,
} from '#shared/constants/index.js';
import { diaCivilNoFuso } from '#shared/validators/index.js';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('#core/tenant/management.js', async (importOriginal) => {
  const original = await importOriginal();

  return {
    ...original,
    TenantManagement: {
      atualizarTenant: vi.fn(),
      atualizarFeaturesTenant: vi.fn(),
      atualizarStatusTenant: vi.fn(),
      atualizarOrigemCobranca: vi.fn(),
      listarAlteracoes: vi.fn(),
    },
  };
});

vi.mock('#core/tenant/cobranca.js', () => ({
  registrarPagamentoManual: vi.fn(),
  listarPagamentosAdmin: vi.fn(),
  listarPagamentosDoTenant: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';

let app;
let tokenMaster;
let tokenDono;
let tokenOperador;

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

  tokenMaster = signAccessToken(app, { tenantId: TENANT, userId: 'u-m', role: 'MASTER' });
  tokenDono = signAccessToken(app, { tenantId: TENANT, userId: 'u-d', role: 'DONO' });
  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-o', role: 'OPERADOR' });
});

afterAll(() => app.close());

beforeEach(() => vi.clearAllMocks());

const comoMaster = () => ({ authorization: `Bearer ${tokenMaster}` });

describe('feature flags no admin', () => {
  it('GET /admin/features devolve o catálogo declarado pelos módulos', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/admin/features',
      headers: comoMaster(),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toContainEqual({ moduleKey: 'crm', featureKey: 'crm.layout' });
  });

  it('só MASTER mexe em flags', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}/features`,
      headers: { authorization: `Bearer ${tokenDono}` },
      payload: { features: [] },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(TenantManagement.atualizarFeaturesTenant).not.toHaveBeenCalled();
  });

  it('PUT /admin/tenants/:id/features repassa a lista e devolve as ligadas', async () => {
    TenantManagement.atualizarFeaturesTenant.mockResolvedValue(['crm.listas']);

    const resposta = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}/features`,
      headers: comoMaster(),
      payload: { features: ['crm.listas'] },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ features: ['crm.listas'] });
    expect(TenantManagement.atualizarFeaturesTenant).toHaveBeenCalledWith(TENANT, ['crm.listas']);
  });

  it('PUT sem a lista → 400', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}/features`,
      headers: comoMaster(),
      payload: {},
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});

describe('fuso horário do tenant', () => {
  it('aceita nome IANA e grava a forma canônica', async () => {
    TenantManagement.atualizarTenant.mockResolvedValue({ id: TENANT });

    const resposta = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}`,
      headers: comoMaster(),
      payload: { fusoHorario: 'america/manaus' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(TenantManagement.atualizarTenant).toHaveBeenCalledWith(TENANT, {
      fusoHorario: 'America/Manaus',
    });
  });

  it('rejeita fuso inexistente com erro no campo', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}`,
      headers: comoMaster(),
      payload: { fusoHorario: 'Marte/Olympus' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.fields).toHaveProperty('fusoHorario');
    expect(TenantManagement.atualizarTenant).not.toHaveBeenCalled();
  });
});

/**
 * M1 (sprint de negócio, decisões do dono em 10/12): troca de status e de
 * origem da cobrança com motivo obrigatório (10 a 500 caracteres) e
 * histórico; pagamento manual com forma de uma lista fixa e vencimento
 * próprio; o DONO lê os pagamentos, o OPERADOR não.
 */
describe('status do tenant com motivo (M1)', () => {
  const MOTIVO_OK = 'Cliente pediu pausa no contrato';
  const { MIN, MAX } = MOTIVO_ALTERACAO_TENANT;
  const SO_ESPACOS = ' '.repeat(MAX - MIN);

  /** @param {object} payload */
  const trocarStatus = (payload, headers = comoMaster()) =>
    app.inject({ method: 'PUT', url: `/admin/tenants/${TENANT}/status`, headers, payload });

  it('sem motivo → 400 e nada muda', async () => {
    const resposta = await trocarStatus({ status: 'suspenso' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.fields).toHaveProperty('motivo');
    expect(TenantManagement.atualizarStatusTenant).not.toHaveBeenCalled();
  });

  it.each([
    ['um a menos que o mínimo', 'a'.repeat(MIN - 1)],
    ['um a mais que o máximo', 'a'.repeat(MAX + 1)],
    ['só espaços', SO_ESPACOS],
  ])('motivo com %s → 400', async (_rotulo, motivo) => {
    const resposta = await trocarStatus({ status: 'suspenso', motivo });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(TenantManagement.atualizarStatusTenant).not.toHaveBeenCalled();
  });

  it.each([
    ['o mínimo de caracteres', 'a'.repeat(MIN)],
    ['o máximo de caracteres', 'a'.repeat(MAX)],
  ])('motivo com %s passa', async (_rotulo, motivo) => {
    TenantManagement.atualizarStatusTenant.mockResolvedValue({ id: TENANT, status: 'suspenso' });

    const resposta = await trocarStatus({ status: 'suspenso', motivo });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  });

  it('repassa status, motivo e o MASTER do token como autor', async () => {
    TenantManagement.atualizarStatusTenant.mockResolvedValue({ id: TENANT, status: 'suspenso' });

    await trocarStatus({ status: 'suspenso', motivo: MOTIVO_OK });

    expect(TenantManagement.atualizarStatusTenant).toHaveBeenCalledWith(TENANT, {
      status: 'suspenso',
      motivo: MOTIVO_OK,
      autorId: 'u-m',
    });
  });

  it('status fora da lista → 400 (os nomes seguem active/past_due)', async () => {
    const resposta = await trocarStatus({ status: 'inadimplente', motivo: MOTIVO_OK });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('só MASTER troca o status', async () => {
    const resposta = await trocarStatus(
      { status: 'active', motivo: MOTIVO_OK },
      { authorization: `Bearer ${tokenDono}` },
    );

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(TenantManagement.atualizarStatusTenant).not.toHaveBeenCalled();
  });

  it('troca de origem da cobrança exige motivo e valor da lista', async () => {
    const semMotivo = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}/origem-cobranca`,
      headers: comoMaster(),
      payload: { origemCobranca: 'asaas' },
    });

    const invalida = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}/origem-cobranca`,
      headers: comoMaster(),
      payload: { origemCobranca: 'pagarme', motivo: MOTIVO_OK },
    });

    expect(semMotivo.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(invalida.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(TenantManagement.atualizarOrigemCobranca).not.toHaveBeenCalled();

    TenantManagement.atualizarOrigemCobranca.mockResolvedValue({ id: TENANT });

    const ok = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${TENANT}/origem-cobranca`,
      headers: comoMaster(),
      payload: { origemCobranca: 'asaas', motivo: MOTIVO_OK },
    });

    expect(ok.statusCode).toBe(HTTP_STATUS.OK);

    expect(TenantManagement.atualizarOrigemCobranca).toHaveBeenCalledWith(TENANT, {
      origemCobranca: 'asaas',
      motivo: MOTIVO_OK,
      autorId: 'u-m',
    });
  });

  it('GET do histórico de alterações, só MASTER', async () => {
    TenantManagement.listarAlteracoes.mockResolvedValue([{ campo: 'status' }]);

    const master = await app.inject({
      method: 'GET',
      url: `/admin/tenants/${TENANT}/alteracoes`,
      headers: comoMaster(),
    });

    const dono = await app.inject({
      method: 'GET',
      url: `/admin/tenants/${TENANT}/alteracoes`,
      headers: { authorization: `Bearer ${tokenDono}` },
    });

    expect(master.statusCode).toBe(HTTP_STATUS.OK);
    expect(master.json().data).toEqual([{ campo: 'status' }]);
    expect(dono.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });
});

describe('pagamento manual (M1)', () => {
  const VALOR_CENTAVOS = 19_900;
  const NEGATIVO = -100;
  const FRACAO = 10.5;
  // `cobrancas.valor_centavos` é INTEGER: acima disso o banco recusaria com 500.
  const ACIMA_DO_INTEGER = 2_147_483_648;
  const PAGAMENTO = {
    valorCentavos: VALOR_CENTAVOS,
    pagoEm: '2026-12-05',
    vencimento: '2026-12-10',
    forma: 'pix',
    observacao: 'Pago por Pix ao sócio',
  };

  /** @param {object} payload */
  const lancar = (payload, headers = comoMaster()) =>
    app.inject({ method: 'POST', url: `/admin/tenants/${TENANT}/pagamentos`, headers, payload });

  it('lança com forma da lista, as duas datas e o MASTER como autor → 201', async () => {
    registrarPagamentoManual.mockResolvedValue({ id: 'cob-1' });

    const resposta = await lancar(PAGAMENTO);

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(registrarPagamentoManual).toHaveBeenCalledWith(TENANT, { ...PAGAMENTO, autorId: 'u-m' });
  });

  it('observação é opcional', async () => {
    registrarPagamentoManual.mockResolvedValue({ id: 'cob-1' });

    const resposta = await lancar({ ...PAGAMENTO, observacao: undefined });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
  });

  it.each([
    ['forma fora da lista', { forma: 'dinheiro' }],
    ['sem forma', { forma: undefined }],
    ['valor zero', { valorCentavos: 0 }],
    ['valor negativo', { valorCentavos: NEGATIVO }],
    ['valor com fração', { valorCentavos: FRACAO }],
    ['valor acima do INTEGER do banco', { valorCentavos: ACIMA_DO_INTEGER }],
    ['sem vencimento', { vencimento: undefined }],
    ['data inexistente', { pagoEm: '2026-02-30' }],
    ['data em outro formato', { vencimento: '10/12/2026' }],
  ])('%s → 400', async (_rotulo, troca) => {
    const resposta = await lancar({ ...PAGAMENTO, ...troca });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(registrarPagamentoManual).not.toHaveBeenCalled();
  });

  // Ajustes do M1 (dono, 10/12): data do pagamento no futuro não existe
  // (padrão de mercado: registra-se um fato); pago antes ou depois do
  // vencimento vale. "Hoje" é o dia civil da plataforma (São Paulo).
  it('data de pagamento no futuro → 400 no campo pagoEm', async () => {
    const UM_DIA_MS = 86_400_000;
    const amanha = diaCivilNoFuso(new Date(Date.now() + UM_DIA_MS), FUSO_HORARIO_PADRAO);
    const resposta = await lancar({ ...PAGAMENTO, pagoEm: amanha, vencimento: amanha });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.fields).toHaveProperty('pagoEm');
    expect(registrarPagamentoManual).not.toHaveBeenCalled();
  });

  it('às 22h30 em São Paulo (01h30 UTC do dia seguinte) o "hoje" ainda é o dia de São Paulo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T01:30:00Z'));

    try {
      registrarPagamentoManual.mockResolvedValue({ id: 'cob-1' });

      // Token assinado no relógio falso, para não vencer nem nascer no futuro.
      const headers = {
        authorization: `Bearer ${signAccessToken(app, { tenantId: TENANT, userId: 'u-m', role: 'MASTER' })}`,
      };
      const diaUtc = await lancar(
        { ...PAGAMENTO, pagoEm: '2026-12-10', vencimento: '2026-12-10' },
        headers,
      );
      const diaSp = await lancar(
        { ...PAGAMENTO, pagoEm: '2026-12-09', vencimento: '2026-12-10' },
        headers,
      );

      expect(diaUtc.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(diaSp.statusCode).toBe(HTTP_STATUS.CREATED);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pago hoje → 201', async () => {
    registrarPagamentoManual.mockResolvedValue({ id: 'cob-1' });

    const hoje = diaCivilNoFuso(new Date(), FUSO_HORARIO_PADRAO);
    const resposta = await lancar({ ...PAGAMENTO, pagoEm: hoje });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
  });

  it('pago depois do vencimento (atrasado) → 201', async () => {
    registrarPagamentoManual.mockResolvedValue({ id: 'cob-1' });

    const resposta = await lancar({ ...PAGAMENTO, pagoEm: '2026-12-05', vencimento: '2026-11-10' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
  });

  it('ignorarDuplicados (confirmação do aviso) chega ao service', async () => {
    registrarPagamentoManual.mockResolvedValue({ id: 'cob-1' });

    const resposta = await lancar({ ...PAGAMENTO, ignorarDuplicados: true });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(registrarPagamentoManual).toHaveBeenCalledWith(TENANT, {
      ...PAGAMENTO,
      ignorarDuplicados: true,
      autorId: 'u-m',
    });
  });

  it('ignorarDuplicados que não é booleano → 400', async () => {
    const resposta = await lancar({ ...PAGAMENTO, ignorarDuplicados: 'sim' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(registrarPagamentoManual).not.toHaveBeenCalled();
  });

  it('só MASTER lança', async () => {
    const resposta = await lancar(PAGAMENTO, { authorization: `Bearer ${tokenDono}` });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('GET admin lista os pagamentos do tenant', async () => {
    listarPagamentosAdmin.mockResolvedValue([{ id: 'cob-1' }]);

    const resposta = await app.inject({
      method: 'GET',
      url: `/admin/tenants/${TENANT}/pagamentos`,
      headers: comoMaster(),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(listarPagamentosAdmin).toHaveBeenCalledWith(TENANT);
  });

  it('o DONO lê os pagamentos do próprio tenant (o tenant vem do token)', async () => {
    listarPagamentosDoTenant.mockResolvedValue([{ id: 'cob-1' }]);

    const resposta = await app.inject({
      method: 'GET',
      url: '/conta/pagamentos',
      headers: { authorization: `Bearer ${tokenDono}` },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(listarPagamentosDoTenant).toHaveBeenCalledWith(TENANT);
  });

  it('o OPERADOR não lê os pagamentos → 403', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/conta/pagamentos',
      headers: { authorization: `Bearer ${tokenOperador}` },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(listarPagamentosDoTenant).not.toHaveBeenCalled();
  });
});
