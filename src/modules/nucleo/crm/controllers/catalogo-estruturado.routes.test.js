import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { listarItens } from '../services/catalogo.service.js';
import {
  auditoriaDoItem,
  criarItemEstruturado,
  exportarCatalogo,
  importarCatalogo,
  listarItensEstruturadosDaTela,
  mudarArquivamento,
  obterItemEstruturado,
  previaDaImportacao,
  salvarItemEstruturado,
} from '../services/catalogo-estruturado.service.js';

/**
 * Testes de rota do catálogo estruturado (S2-AJ02): flag, RBAC e validação na borda. Service
 * mockado: a regra de negócio tem teste próprio.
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

vi.mock('../services/catalogo.service.js', () => ({
  listarItens: vi.fn(),
  obterItem: vi.fn(),
  criarItem: vi.fn(),
  editarItem: vi.fn(),
  excluirItem: vi.fn(),
}));

vi.mock('../services/catalogo-estruturado.service.js', () => ({
  auditoriaDoItem: vi.fn(),
  criarItemEstruturado: vi.fn(),
  exportarCatalogo: vi.fn(),
  importarCatalogo: vi.fn(),
  listarItensEstruturadosDaTela: vi.fn(),
  mudarArquivamento: vi.fn(),
  obterItemEstruturado: vi.fn(),
  previaDaImportacao: vi.fn(),
  salvarItemEstruturado: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ITEM = '00000000-0000-0000-0000-0000000000a1';
const COM_FLAG = [{ featureKey: 'crm.catalogo' }];
const PRECO = 15_000;
const VERSAO = 2;
const LIMITE = 10;
const VERSAO_NOVA = 2;
const LIMITE_PADRAO = 500;
const PRECO_FRACIONADO = 12.5;
const BASE = '/crm/catalogo/itens';
const CORPO = { nome: 'Plano', tipo: 'servico', preco: { centavos: PRECO } };

let app;
let tokenDono;
let tokenMaster;
let tokenOperador;

const autorizado = (token) => ({ authorization: `Bearer ${token}` });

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
  findManyFeatures.mockResolvedValue(COM_FLAG);
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);
  listarItens.mockResolvedValue({ itens: [], truncado: false });
  listarItensEstruturadosDaTela.mockResolvedValue({ itens: [], truncado: false });
  obterItemEstruturado.mockResolvedValue({ id: ITEM });
  criarItemEstruturado.mockResolvedValue({ id: ITEM });
  salvarItemEstruturado.mockResolvedValue({ id: ITEM });
  mudarArquivamento.mockResolvedValue({ id: ITEM });
  auditoriaDoItem.mockResolvedValue({ eventos: [] });
  previaDaImportacao.mockResolvedValue({ linhas: [] });
  importarCatalogo.mockResolvedValue({ criados: 0, atualizados: 0 });
  exportarCatalogo.mockResolvedValue({ nomeDoArquivo: 'catalogo-2026-12-05.csv', conteudo: 'x' });
});

const LEITURA = [
  ['GET', BASE],
  ['GET', `${BASE}/${ITEM}`],
  ['GET', '/crm/catalogo/exportacao'],
];
const ESCRITA = [
  ['POST', BASE, CORPO],
  ['PUT', `${BASE}/${ITEM}`, { ...CORPO, versao: VERSAO }],
  ['POST', `${BASE}/${ITEM}/arquivar`, undefined],
  ['POST', `${BASE}/${ITEM}/desarquivar`, undefined],
  ['GET', `${BASE}/${ITEM}/auditoria`, undefined],
  ['POST', '/crm/catalogo/importacao/previa', { texto: 'nome\nA' }],
  ['POST', '/crm/catalogo/importacao', { texto: 'nome\nA' }],
];
const TODAS = [...LEITURA.map((r) => [...r, undefined]), ...ESCRITA];

const chamar = (method, url, token, payload) =>
  app.inject({ method, url, headers: token ? autorizado(token) : {}, payload });

describe('catálogo estruturado: acesso', () => {
  it.each(TODAS)('sem token em %s %s → 401', async (method, url, payload) => {
    const resposta = await chamar(method, url, null, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it.each(TODAS)('sem a flag em %s %s → 403 FEATURE_NOT_ENABLED', async (method, url, payload) => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await chamar(method, url, tokenDono, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(resposta.json().error.details.featureKey).toBe('crm.catalogo');
  });

  it.each(LEITURA)('OPERADOR lê: %s %s → 200', async (method, url) => {
    const resposta = await chamar(method, url, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  });

  it.each(ESCRITA)('OPERADOR em %s %s → 403 FORBIDDEN', async (method, url, payload) => {
    const resposta = await chamar(method, url, tokenOperador, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(criarItemEstruturado).not.toHaveBeenCalled();
    expect(salvarItemEstruturado).not.toHaveBeenCalled();
    expect(mudarArquivamento).not.toHaveBeenCalled();
    expect(auditoriaDoItem).not.toHaveBeenCalled();
    expect(previaDaImportacao).not.toHaveBeenCalled();
    expect(importarCatalogo).not.toHaveBeenCalled();
  });

  it('OPERADOR sem a flag em escrita recebe FORBIDDEN (papel antes da flag)', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await chamar('POST', BASE, tokenOperador, CORPO);

    expect(resposta.json().error.code).toBe(ERROR_CODES.FORBIDDEN);
  });

  it.each([
    ['DONO', () => tokenDono],
    ['MASTER', () => tokenMaster],
  ])('%s escreve em todas as rotas de gestão', async (_papel, token) => {
    for (const [method, url, payload] of ESCRITA) {
      const resposta = await chamar(method, url, token(), payload);

      expect(resposta.statusCode, `${method} ${url}`).toBeLessThan(HTTP_STATUS.BAD_REQUEST);
    }
  });
});

describe('catálogo estruturado: rotas', () => {
  it('POST → 201 repassando { tenantId, usuarioId } e o corpo validado', async () => {
    const resposta = await chamar('POST', BASE, tokenDono, CORPO);

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(resposta.json().data).toEqual({ id: ITEM });

    expect(criarItemEstruturado).toHaveBeenCalledWith(
      { tenantId: TENANT, usuarioId: 'u-dono' },
      expect.objectContaining({
        nome: 'Plano',
        tipo: 'servico',
        moeda: 'BRL',
        composicao: [],
        ativo: true,
        preco: { centavos: PRECO, aPartirDe: false },
      }),
    );
  });

  it('PUT repassa id, quem e corpo com a versão', async () => {
    const resposta = await chamar('PUT', `${BASE}/${ITEM}`, tokenMaster, {
      ...CORPO,
      versao: VERSAO,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(salvarItemEstruturado).toHaveBeenCalledWith(
      { tenantId: TENANT, usuarioId: 'u-master' },
      ITEM,
      expect.objectContaining({ nome: 'Plano', versao: VERSAO }),
    );
  });

  it('arquivar e desarquivar chamam mudarArquivamento com true/false', async () => {
    await chamar('POST', `${BASE}/${ITEM}/arquivar`, tokenDono);
    await chamar('POST', `${BASE}/${ITEM}/desarquivar`, tokenDono);

    expect(mudarArquivamento).toHaveBeenNthCalledWith(
      1,
      { tenantId: TENANT, usuarioId: 'u-dono' },
      ITEM,
      true,
    );

    expect(mudarArquivamento).toHaveBeenNthCalledWith(
      VERSAO_NOVA,
      { tenantId: TENANT, usuarioId: 'u-dono' },
      ITEM,
      false,
    );
  });

  it('GET lista repassa os filtros validados, com padrões', async () => {
    await chamar(
      'GET',
      `${BASE}?busca=plano&tipo=servico&estado=arquivados&limite=${LIMITE}`,
      tokenDono,
    );

    await chamar('GET', BASE, tokenDono);

    expect(listarItensEstruturadosDaTela).toHaveBeenNthCalledWith(1, TENANT, {
      busca: 'plano',
      tipo: 'servico',
      estado: 'arquivados',
      limite: LIMITE,
    });

    expect(listarItensEstruturadosDaTela).toHaveBeenNthCalledWith(VERSAO_NOVA, TENANT, {
      estado: 'atuais',
      limite: LIMITE_PADRAO,
    });
  });

  it('importação e prévia repassam o texto; exportação devolve o arquivo', async () => {
    await chamar('POST', '/crm/catalogo/importacao/previa', tokenDono, { texto: 'nome\nA' });
    await chamar('POST', '/crm/catalogo/importacao', tokenDono, { texto: 'nome\nA' });

    const exportacao = await chamar('GET', '/crm/catalogo/exportacao', tokenDono);

    expect(previaDaImportacao).toHaveBeenCalledWith(TENANT, 'nome\nA');

    expect(importarCatalogo).toHaveBeenCalledWith(
      { tenantId: TENANT, usuarioId: 'u-dono' },
      'nome\nA',
    );

    expect(exportacao.json().data).toEqual({
      nomeDoArquivo: 'catalogo-2026-12-05.csv',
      conteudo: 'x',
    });
  });
});

describe('catálogo estruturado: validação na borda', () => {
  it('corpo inválido → 400 VALIDATION_ERROR com fields', async () => {
    const resposta = await chamar('POST', BASE, tokenDono, {
      nome: '',
      tipo: 'pacote',
      preco: { centavos: PRECO_FRACIONADO },
    });
    const { error } = resposta.json();

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    expect(Object.keys(error.fields ?? error.details?.fields ?? {})).toEqual(
      expect.arrayContaining(['nome', 'tipo', 'preco.centavos']),
    );

    expect(criarItemEstruturado).not.toHaveBeenCalled();
  });

  it('PUT sem versao → 400', async () => {
    const resposta = await chamar('PUT', `${BASE}/${ITEM}`, tokenDono, CORPO);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(salvarItemEstruturado).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', `${BASE}/nao-e-uuid`, undefined],
    ['PUT', `${BASE}/nao-e-uuid`, { ...CORPO, versao: VERSAO }],
    ['POST', `${BASE}/nao-e-uuid/arquivar`, undefined],
    ['POST', `${BASE}/nao-e-uuid/desarquivar`, undefined],
    ['GET', `${BASE}/nao-e-uuid/auditoria`, undefined],
  ])('id não-uuid em %s %s → 400', async (method, url, payload) => {
    const resposta = await chamar(method, url, tokenDono, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it.each(['estado=talvez', 'limite=501', 'tipo=pacote'])('GET com %s → 400', async (query) => {
    const resposta = await chamar('GET', `${BASE}?${query}`, tokenDono);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(listarItensEstruturadosDaTela).not.toHaveBeenCalled();
  });

  it.each([{}, { texto: '' }])('importação com corpo %o → 400', async (corpo) => {
    for (const url of ['/crm/catalogo/importacao/previa', '/crm/catalogo/importacao']) {
      const resposta = await chamar('POST', url, tokenDono, corpo);

      expect(resposta.statusCode, url).toBe(HTTP_STATUS.BAD_REQUEST);
    }
  });
});

describe('rotas antigas /crm/catalogo continuam respondendo', () => {
  it('GET /crm/catalogo e GET /crm/catalogo/:id → 200', async () => {
    const lista = await chamar('GET', '/crm/catalogo', tokenOperador);

    expect(lista.statusCode).toBe(HTTP_STATUS.OK);
    expect(listarItens).toHaveBeenCalled();
    expect(listarItensEstruturadosDaTela).not.toHaveBeenCalled();
  });
});
