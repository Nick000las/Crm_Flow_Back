import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { loadEnv } from '#core/config/env.js';
import { AppError } from '#core/errors/app-error.js';
import { aceitarDocumentoLegal } from '#core/legal/aceites-legais.js';
import { buscarDocumentoLegal, listarDocumentosAgendados } from '#core/legal/documentos-legais.js';
import { exigirAceitesLegais, pendenciasLegais } from '#core/legal/portao-legal.js';
import { listarPagamentosDoTenant } from '#core/tenant/cobranca.js';
import { DOCUMENTO_LEGAL, HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('#core/legal/aceites-legais.js', () => ({
  aceitarDocumentoLegal: vi.fn(),
  listarAceitesDoTenant: vi.fn(),
}));

vi.mock('#core/legal/documentos-legais.js', () => ({
  buscarDocumentoLegal: vi.fn(),
  listarDocumentosAgendados: vi.fn(),
  listarDocumentosLegais: vi.fn(),
  publicarDocumentoLegal: vi.fn(),
}));

vi.mock('#core/tenant/cobranca.js', () => ({
  listarPagamentosAdmin: vi.fn(),
  listarPagamentosDoTenant: vi.fn().mockResolvedValue([]),
  registrarPagamentoManual: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const USUARIO = '00000000-0000-0000-0000-000000000002';
const DOCUMENTO = '00000000-0000-0000-0000-000000000003';
const IP = '203.0.113.7';
const TAMANHO_USER_AGENT = 512;
const VERSAO_VIGENTE = 2;
const VERSAO_AGENDADA = 3;

const PENDENTE = {
  documentoId: DOCUMENTO,
  tipo: DOCUMENTO_LEGAL.TERMOS_USO,
  versao: VERSAO_VIGENTE,
  vigenteDesde: '2026-12-01T03:00:00.000Z',
  quemAceita: 'dono',
  podeAceitar: true,
};

let app;
let token;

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

  token = signAccessToken(app, { tenantId: TENANT, userId: USUARIO, role: ROLES.DONO });
});

afterAll(() => app.close());

beforeEach(() => {
  vi.clearAllMocks();
  exigirAceitesLegais.mockResolvedValue(undefined);
  pendenciasLegais.mockResolvedValue({ pendentes: [PENDENTE], aguardandoDono: false });
  listarDocumentosAgendados.mockResolvedValue([]);
});

const autorizado = (extra = {}) => ({ authorization: `Bearer ${token}`, ...extra });

const bloquear = () =>
  exigirAceitesLegais.mockRejectedValue(
    new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.ACEITE_LEGAL_PENDENTE,
      message: 'Aceite pendente',
    }),
  );

describe('bloqueio por aceite pendente (decisão do dono, 11/12: bloqueio total)', () => {
  it('rota comum com aceite pendente → 403 ACEITE_LEGAL_PENDENTE', async () => {
    bloquear();

    const resposta = await app.inject({
      method: 'GET',
      url: '/conta/pagamentos',
      headers: autorizado(),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.ACEITE_LEGAL_PENDENTE);
    expect(listarPagamentosDoTenant).not.toHaveBeenCalled();

    expect(exigirAceitesLegais).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: USUARIO,
      role: ROLES.DONO,
    });
  });

  it('sem pendência, a rota comum segue', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/conta/pagamentos',
      headers: autorizado(),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  });

  it('as rotas de aceite ficam livres do bloqueio', async () => {
    bloquear();
    aceitarDocumentoLegal.mockResolvedValue({ aceite: { documentoId: DOCUMENTO }, criado: true });
    buscarDocumentoLegal.mockResolvedValue({ id: DOCUMENTO, conteudo: '# Termos' });

    const pendencias = await app.inject({
      method: 'GET',
      url: '/legal/pendencias',
      headers: autorizado(),
    });
    const documento = await app.inject({
      method: 'GET',
      url: `/legal/documentos/${DOCUMENTO}`,
      headers: autorizado(),
    });
    const aceite = await app.inject({
      method: 'POST',
      url: '/legal/aceites',
      headers: autorizado(),
      payload: { documentoId: DOCUMENTO },
    });

    expect([pendencias.statusCode, documento.statusCode, aceite.statusCode]).toEqual([
      HTTP_STATUS.OK,
      HTTP_STATUS.OK,
      HTTP_STATUS.CREATED,
    ]);
  });
});

describe('GET /legal/pendencias', () => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method: 'GET', url: '/legal/pendencias' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it('devolve as pendências do usuário e as versões agendadas', async () => {
    const agendado = {
      documentoId: DOCUMENTO,
      tipo: DOCUMENTO_LEGAL.PRIVACIDADE,
      versao: VERSAO_AGENDADA,
      vigenteDesde: '2027-01-10T03:00:00.000Z',
    };

    listarDocumentosAgendados.mockResolvedValue([agendado]);

    const resposta = await app.inject({
      method: 'GET',
      url: '/legal/pendencias',
      headers: autorizado(),
    });

    expect(resposta.json().data).toEqual({
      pendentes: [PENDENTE],
      aguardandoDono: false,
      agendados: [agendado],
    });

    expect(pendenciasLegais).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: USUARIO,
      role: ROLES.DONO,
    });
  });
});

describe('GET /legal/documentos/:id', () => {
  it('id inválido → 400', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/legal/documentos/abc',
      headers: autorizado(),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('devolve o documento com o texto', async () => {
    buscarDocumentoLegal.mockResolvedValue({ id: DOCUMENTO, conteudo: '# Termos' });

    const resposta = await app.inject({
      method: 'GET',
      url: `/legal/documentos/${DOCUMENTO}`,
      headers: autorizado(),
    });

    expect(resposta.json().data).toEqual({ id: DOCUMENTO, conteudo: '# Termos' });
    expect(buscarDocumentoLegal).toHaveBeenCalledWith(DOCUMENTO);
  });
});

describe('POST /legal/aceites', () => {
  it('sem documentoId válido → 400', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: '/legal/aceites',
      headers: autorizado(),
      payload: { documentoId: 'x' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(aceitarDocumentoLegal).not.toHaveBeenCalled();
  });

  it('grava com o usuário do token, o IP e o user-agent (cortado em 512)', async () => {
    aceitarDocumentoLegal.mockResolvedValue({ aceite: { documentoId: DOCUMENTO }, criado: true });

    const resposta = await app.inject({
      method: 'POST',
      url: '/legal/aceites',
      remoteAddress: IP,
      headers: autorizado({ 'user-agent': 'a'.repeat(TAMANHO_USER_AGENT + 1) }),
      payload: { documentoId: DOCUMENTO },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(aceitarDocumentoLegal).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: USUARIO,
      role: ROLES.DONO,
      documentoId: DOCUMENTO,
      ip: IP,
      userAgent: 'a'.repeat(TAMANHO_USER_AGENT),
    });
  });

  it('aceite que já existia → 200 (idempotente)', async () => {
    aceitarDocumentoLegal.mockResolvedValue({ aceite: { documentoId: DOCUMENTO }, criado: false });

    const resposta = await app.inject({
      method: 'POST',
      url: '/legal/aceites',
      headers: autorizado(),
      payload: { documentoId: DOCUMENTO },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toEqual({ documentoId: DOCUMENTO });
  });
});
