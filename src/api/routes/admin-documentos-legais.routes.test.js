import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { loadEnv } from '#core/config/env.js';
import { listarAceitesDoTenant } from '#core/legal/aceites-legais.js';
import {
  buscarDocumentoLegal,
  listarDocumentosLegais,
  publicarDocumentoLegal,
} from '#core/legal/documentos-legais.js';
import { DOCUMENTO_LEGAL, HTTP_STATUS, ROLES } from '#shared/constants/index.js';

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

vi.mock('#core/legal/aceites-legais.js', () => ({
  aceitarDocumentoLegal: vi.fn(),
  listarAceitesDoTenant: vi.fn().mockResolvedValue([]),
}));

vi.mock('#core/legal/documentos-legais.js', () => ({
  buscarDocumentoLegal: vi.fn(),
  listarDocumentosAgendados: vi.fn(),
  listarDocumentosLegais: vi.fn().mockResolvedValue([]),
  publicarDocumentoLegal: vi.fn().mockResolvedValue({ id: 'doc' }),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const MASTER = '00000000-0000-0000-0000-000000000009';
const DOCUMENTO = '00000000-0000-0000-0000-000000000003';
const CONTEUDO_MAX = 200_000;
const UM_DIA_MS = 86_400_000;
const VERSAO_QUALQUER = 7;

let app;
let tokenMaster;
let tokenDono;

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

  tokenMaster = signAccessToken(app, { tenantId: null, userId: MASTER, role: ROLES.MASTER });
  tokenDono = signAccessToken(app, { tenantId: TENANT, userId: MASTER, role: ROLES.DONO });
});

afterAll(() => app.close());

beforeEach(() => vi.clearAllMocks());

/** @param {string} token */
const como = (token) => ({ authorization: `Bearer ${token}` });

/** @param {object} payload */
const publicar = (payload, token = tokenMaster) =>
  app.inject({ method: 'POST', url: '/admin/documentos-legais', headers: como(token), payload });

describe('POST /admin/documentos-legais', () => {
  it('só o MASTER publica (DONO → 403)', async () => {
    const resposta = await publicar(
      { tipo: DOCUMENTO_LEGAL.TERMOS_USO, conteudo: '# Termos' },
      tokenDono,
    );

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(publicarDocumentoLegal).not.toHaveBeenCalled();
  });

  it('sem vigência: publica para valer já, com o MASTER como autor', async () => {
    const resposta = await publicar({ tipo: DOCUMENTO_LEGAL.TERMOS_USO, conteudo: '# Termos' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(publicarDocumentoLegal).toHaveBeenCalledWith({
      tipo: DOCUMENTO_LEGAL.TERMOS_USO,
      conteudo: '# Termos',
      vigenteDesde: undefined,
      autorId: MASTER,
    });
  });

  it('vigência futura passa como data', async () => {
    const futuro = new Date(Date.now() + UM_DIA_MS);

    await publicar({
      tipo: DOCUMENTO_LEGAL.PRIVACIDADE,
      conteudo: '# Privacidade',
      vigenteDesde: futuro.toISOString(),
    });

    expect(publicarDocumentoLegal.mock.calls[0][0].vigenteDesde).toEqual(futuro);
  });

  it.each([
    ['tipo fora da lista', { tipo: 'contrato', conteudo: '# X' }],
    ['texto vazio', { tipo: DOCUMENTO_LEGAL.DPA, conteudo: '   ' }],
    [
      'texto acima do limite',
      { tipo: DOCUMENTO_LEGAL.DPA, conteudo: 'a'.repeat(CONTEUDO_MAX + 1) },
    ],
    [
      'vigência no passado',
      {
        tipo: DOCUMENTO_LEGAL.TERMOS_IA,
        conteudo: '# IA',
        vigenteDesde: new Date(Date.now() - UM_DIA_MS).toISOString(),
      },
    ],
    [
      'vigência sem fuso',
      { tipo: DOCUMENTO_LEGAL.DPA, conteudo: '# X', vigenteDesde: '2027-01-01' },
    ],
    ['campo desconhecido', { tipo: DOCUMENTO_LEGAL.DPA, conteudo: '# X', versao: VERSAO_QUALQUER }],
  ])('%s → 400', async (_caso, payload) => {
    const resposta = await publicar(payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(publicarDocumentoLegal).not.toHaveBeenCalled();
  });
});

describe('leituras do MASTER', () => {
  it('lista as versões publicadas', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/admin/documentos-legais',
      headers: como(tokenMaster),
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(listarDocumentosLegais).toHaveBeenCalled();
  });

  it('lê uma versão com o texto (id inválido → 400)', async () => {
    buscarDocumentoLegal.mockResolvedValue({ id: DOCUMENTO, conteudo: '# Termos' });

    const invalido = await app.inject({
      method: 'GET',
      url: '/admin/documentos-legais/abc',
      headers: como(tokenMaster),
    });
    const valido = await app.inject({
      method: 'GET',
      url: `/admin/documentos-legais/${DOCUMENTO}`,
      headers: como(tokenMaster),
    });

    expect(invalido.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(valido.json().data).toEqual({ id: DOCUMENTO, conteudo: '# Termos' });
  });

  it('lista os aceites de um tenant; o DONO não lê (403)', async () => {
    const master = await app.inject({
      method: 'GET',
      url: `/admin/tenants/${TENANT}/aceites-legais`,
      headers: como(tokenMaster),
    });
    const dono = await app.inject({
      method: 'GET',
      url: `/admin/tenants/${TENANT}/aceites-legais`,
      headers: como(tokenDono),
    });

    expect(master.statusCode).toBe(HTTP_STATUS.OK);
    expect(listarAceitesDoTenant).toHaveBeenCalledWith(TENANT);
    expect(dono.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });
});
