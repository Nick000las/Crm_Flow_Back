import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { LIMITES_DO_CANAL } from '../constants.js';
import {
  cadastrarCanal,
  editarCanal,
  listarCanaisDoTenant,
  vincularFilaDoCanal,
} from '../services/canais.service.js';

/**
 * Testes de rota do cadastro de canais: autenticação, módulo, flag, papel e
 * validação na borda HTTP. O service é mockado; a regra tem teste próprio.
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

vi.mock('../adapters/filas.repository.js', () => ({
  enfileirarEntradas: vi.fn(),
  enfileirarMidia: vi.fn(),
  encerrarFilas: vi.fn(),
}));

vi.mock('../services/canais.service.js', () => ({
  listarCanaisDoTenant: vi.fn(),
  cadastrarCanal: vi.fn(),
  editarCanal: vi.fn(),
  vincularFilaDoCanal: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const URL = '/atendimento/canais';
const COM_FLAG = [{ featureKey: 'atendimento.canal_whatsapp' }];
const CORPO_VALIDO = { nome: 'Vendas', phoneNumberId: '123456789012345' };
const TOKEN_CURTO = 'curto';
const TOKEN_LONGO = 'x'.repeat(LIMITES_DO_CANAL.TOKEN_MAX + 1);
const NOME_LONGO = 'n'.repeat(LIMITES_DO_CANAL.NOME_MAX + 1);
const NUMERO_LONGO = 'n'.repeat(LIMITES_DO_CANAL.NUMERO_EXIBICAO_MAX + 1);
const ID_LONGO = '1'.repeat(LIMITES_DO_CANAL.PHONE_NUMBER_ID_MAX + 1);

let app;
let tokenDono;
let tokenMaster;
let tokenOperador;

/** @param {string} token */
const autorizado = (token) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  app = await buildApp({
    config: loadEnv({
      NODE_ENV: 'test',
      JWT_SECRET: 'access-secret-with-at-least-32-characters',
      JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    }),
    logger: false,
  });

  tokenDono = signAccessToken(app, { tenantId: TENANT, userId: 'u-dono', role: 'DONO' });
  tokenMaster = signAccessToken(app, { tenantId: TENANT, userId: 'u-master', role: 'MASTER' });
  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-op', role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyModulos.mockResolvedValue([{ moduleKey: 'atendimento' }]);
  findManyFeatures.mockResolvedValue(COM_FLAG);
  listarCanaisDoTenant.mockResolvedValue([]);
  cadastrarCanal.mockResolvedValue({ id: CANAL });
  editarCanal.mockResolvedValue({ id: CANAL });
});

describe('autenticação, módulo, flag e papel', () => {
  it.each([
    ['GET', URL],
    ['POST', URL],
    ['PUT', `${URL}/${CANAL}`],
  ])('sem token em %s %s → 401', async (method, url) => {
    const resposta = await app.inject({ method, url, payload: method === 'GET' ? undefined : {} });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it('tenant sem o módulo atendimento → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await app.inject({ method: 'GET', url: URL, headers: autorizado(tokenDono) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
    expect(listarCanaisDoTenant).not.toHaveBeenCalled();
  });

  it('flag desligada → 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await app.inject({ method: 'GET', url: URL, headers: autorizado(tokenDono) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(listarCanaisDoTenant).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', URL],
    ['POST', URL],
    ['PUT', `${URL}/${CANAL}`],
  ])('OPERADOR em %s %s → 403 FORBIDDEN, mesmo com a flag ligada', async (method, url) => {
    const resposta = await app.inject({
      method,
      url,
      headers: autorizado(tokenOperador),
      payload: method === 'GET' ? undefined : CORPO_VALIDO,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(listarCanaisDoTenant).not.toHaveBeenCalled();
    expect(cadastrarCanal).not.toHaveBeenCalled();
    expect(editarCanal).not.toHaveBeenCalled();
  });

  it('o papel é conferido antes da flag: OPERADOR sem flag também recebe FORBIDDEN', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await app.inject({
      method: 'GET',
      url: URL,
      headers: autorizado(tokenOperador),
    });

    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
  });
});

describe('GET /atendimento/canais', () => {
  it.each([
    ['DONO', () => tokenDono],
    ['MASTER', () => tokenMaster],
  ])('%s lista os canais do tenant do token', async (_papel, token) => {
    listarCanaisDoTenant.mockResolvedValue([{ id: CANAL, tokenConfigurado: false }]);

    const resposta = await app.inject({ method: 'GET', url: URL, headers: autorizado(token()) });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(resposta.json()).toEqual({
      statusCode: HTTP_STATUS.OK,
      data: [{ id: CANAL, tokenConfigurado: false }],
    });

    expect(listarCanaisDoTenant).toHaveBeenCalledWith(TENANT);
  });
});

describe('POST /atendimento/canais', () => {
  /** @param {unknown} payload */
  const postar = (payload) =>
    app.inject({ method: 'POST', url: URL, headers: autorizado(tokenDono), payload });

  it('corpo completo → 201 com o que o service devolveu', async () => {
    const corpo = {
      ...CORPO_VALIDO,
      numeroExibicao: '+55 11 99999-0000',
      wabaId: '987654321',
      token: 'E'.repeat(LIMITES_DO_CANAL.TOKEN_MIN),
      estado: 'ativo',
    };
    const resposta = await postar(corpo);

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(resposta.json().data).toEqual({ id: CANAL });
    expect(cadastrarCanal).toHaveBeenCalledWith(TENANT, corpo);
  });

  it('só o obrigatório é aceito', async () => {
    expect((await postar(CORPO_VALIDO)).statusCode).toBe(HTTP_STATUS.CREATED);
    expect(cadastrarCanal).toHaveBeenCalledWith(TENANT, CORPO_VALIDO);
  });

  it.each([
    ['sem nome', { phoneNumberId: '12345' }, 'nome'],
    ['nome vazio', { ...CORPO_VALIDO, nome: '   ' }, 'nome'],
    ['nome longo', { ...CORPO_VALIDO, nome: NOME_LONGO }, 'nome'],
    ['sem phoneNumberId', { nome: 'Vendas' }, 'phoneNumberId'],
    ['phoneNumberId com letra', { ...CORPO_VALIDO, phoneNumberId: '12345a' }, 'phoneNumberId'],
    ['phoneNumberId curto', { ...CORPO_VALIDO, phoneNumberId: '1234' }, 'phoneNumberId'],
    ['phoneNumberId longo', { ...CORPO_VALIDO, phoneNumberId: ID_LONGO }, 'phoneNumberId'],
    ['numeroExibicao longo', { ...CORPO_VALIDO, numeroExibicao: NUMERO_LONGO }, 'numeroExibicao'],
    ['wabaId com letra', { ...CORPO_VALIDO, wabaId: 'abc' }, 'wabaId'],
    ['token curto', { ...CORPO_VALIDO, token: TOKEN_CURTO }, 'token'],
    ['token longo', { ...CORPO_VALIDO, token: TOKEN_LONGO }, 'token'],
    ['estado erro', { ...CORPO_VALIDO, estado: 'erro' }, 'estado'],
    ['estado desconhecido', { ...CORPO_VALIDO, estado: 'pausado' }, 'estado'],
    ['campo a mais', { ...CORPO_VALIDO, tipo: 'whatsapp' }, null],
  ])('%s → 400', async (_caso, corpo, campo) => {
    const resposta = await postar(corpo);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    if (campo) {
      expect(resposta.json().error.fields).toHaveProperty(campo);
    }

    expect(cadastrarCanal).not.toHaveBeenCalled();
  });
});

describe('PUT /atendimento/canais/:id', () => {
  /** @param {unknown} payload @param {string} [id] */
  const colocar = (payload, id = CANAL) =>
    app.inject({
      method: 'PUT',
      url: `${URL}/${id}`,
      headers: autorizado(tokenMaster),
      payload,
    });

  it('parcial → 200 e o service recebe tenant, id e só o que veio', async () => {
    const resposta = await colocar({ nome: 'Novo nome' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(editarCanal).toHaveBeenCalledWith(TENANT, CANAL, { nome: 'Novo nome' });
  });

  it('`token: null` chega ao service (apagar o token)', async () => {
    await colocar({ token: null, estado: 'inativo' });
    expect(editarCanal).toHaveBeenCalledWith(TENANT, CANAL, { token: null, estado: 'inativo' });
  });

  it('phoneNumberId pode mudar', async () => {
    await colocar({ phoneNumberId: '555555' });
    expect(editarCanal).toHaveBeenCalledWith(TENANT, CANAL, { phoneNumberId: '555555' });
  });

  it.each([
    ['corpo vazio', {}, null],
    ['estado erro', { estado: 'erro' }, 'estado'],
    ['nome nulo', { nome: null }, 'nome'],
    ['phoneNumberId inválido', { phoneNumberId: 'x' }, 'phoneNumberId'],
    ['token curto', { token: TOKEN_CURTO }, 'token'],
    ['campo a mais', { id: CANAL }, null],
  ])('%s → 400', async (_caso, corpo, campo) => {
    const resposta = await colocar(corpo);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    if (campo) {
      expect(resposta.json().error.fields).toHaveProperty(campo);
    }

    expect(editarCanal).not.toHaveBeenCalled();
  });

  it('id que não é uuid → 400, sem chegar ao service', async () => {
    const resposta = await colocar({ nome: 'x' }, 'nao-e-uuid');

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(editarCanal).not.toHaveBeenCalled();
  });
});

describe('PUT /atendimento/canais/:id/fila (S3-C06)', () => {
  const FILA = '00000000-0000-4000-8000-0000000000f1';
  const COM_INBOX = [...COM_FLAG, { featureKey: 'atendimento.inbox' }];

  /** @param {unknown} payload @param {string} [token] */
  const vincular = (payload, token = tokenDono) =>
    app.inject({ method: 'PUT', url: `${URL}/${CANAL}/fila`, headers: autorizado(token), payload });

  beforeEach(() => {
    findManyFeatures.mockResolvedValue(COM_INBOX);
    vincularFilaDoCanal.mockResolvedValue({ id: CANAL });
  });

  it.each([[{ filaId: FILA }], [{ filaId: null }]])('o DONO grava %o', async (corpo) => {
    expect((await vincular(corpo)).statusCode).toBe(HTTP_STATUS.OK);
    expect(vincularFilaDoCanal).toHaveBeenCalledWith(TENANT, CANAL, corpo);
  });

  it.each([
    ['MASTER', () => tokenMaster],
    ['OPERADOR', () => tokenOperador],
  ])('%s não vincula', async (_papel, token) => {
    expect((await vincular({ filaId: FILA }, token())).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(vincularFilaDoCanal).not.toHaveBeenCalled();
  });

  it('sem a flag do inbox → 403', async () => {
    findManyFeatures.mockResolvedValue(COM_FLAG);

    expect((await vincular({ filaId: FILA })).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(vincularFilaDoCanal).not.toHaveBeenCalled();
  });

  it.each([[{}], [{ filaId: 'x' }], [{ filaId: FILA, tenantId: TENANT }]])(
    'corpo inválido %o → 400',
    async (corpo) => {
      expect((await vincular(corpo)).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(vincularFilaDoCanal).not.toHaveBeenCalled();
    },
  );
});
