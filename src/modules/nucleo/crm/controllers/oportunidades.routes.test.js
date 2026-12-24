/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
import { Buffer } from 'node:buffer';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { CRM_FEATURES } from '../constants.js';
import * as lista from '../services/lista-oportunidades.service.js';
import * as oportunidades from '../services/oportunidades.service.js';
import * as pdf from '../services/orcamento-pdf-download.service.js';
import * as orcamentos from '../services/orcamentos.service.js';
import * as painel from '../services/painel-oportunidade.service.js';
import * as visibilidade from '../services/visibilidade-pipeline.service.js';

/**
 * Rotas de oportunidades (lista, painel, edição, situação, funil) e de um orçamento (leitura,
 * exclusão, situação, histórico e PDF): acesso, validação, visibilidade e o que chega ao
 * service. Services mockados.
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

vi.mock('../services/lista-oportunidades.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listarOportunidades: vi.fn(),
}));

vi.mock('../services/painel-oportunidade.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  buscarPainelDaOportunidade: vi.fn(),
}));

vi.mock('../services/oportunidades.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  definirArquivamentoDaOportunidade: vi.fn(),
  definirLixeiraDaOportunidade: vi.fn(),
  editarOportunidade: vi.fn(),
  moverOportunidadeParaOutroFunil: vi.fn(),
  mudarStatusDaOportunidade: vi.fn(),
}));

vi.mock('../services/orcamentos.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  excluirOrcamento: vi.fn(),
  listarHistorico: vi.fn(),
  mudarSituacaoDoOrcamento: vi.fn(),
  obterOrcamento: vi.fn(),
}));

vi.mock('../services/orcamento-pdf-download.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  baixarPdfDoOrcamento: vi.fn(),
}));

vi.mock('../services/visibilidade-pipeline.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  garantirPessoaVisivel: vi.fn(),
  garantirOportunidadeVisivel: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ID = '00000000-0000-0000-0000-0000000000a1';
const OUTRO = '00000000-0000-0000-0000-0000000000b1';
const VERSAO = '2030-01-10T12:00:00.000Z';
const NEGOCIO = `/crm/oportunidades/${ID}`;
const ORCAMENTO = `${NEGOCIO}/orcamentos/${OUTRO}`;

let app;
let tokenDono;
let tokenOperador;

const pedir = (method, url, payload, token = tokenDono) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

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
  tokenOperador = signAccessToken(app, { tenantId: TENANT, userId: 'u-op', role: 'OPERADOR' });
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyFeatures.mockResolvedValue([{ featureKey: CRM_FEATURES.ORCAMENTOS }]);
  findManyModulos.mockResolvedValue([{ moduleKey: 'crm' }]);

  for (const modulo of [lista, painel, oportunidades, orcamentos, pdf, visibilidade]) {
    for (const funcao of Object.values(modulo).filter((item) => vi.isMockFunction(item))) {
      funcao.mockReset();
      funcao.mockResolvedValue({ id: ID });
    }
  }

  pdf.baixarPdfDoOrcamento.mockResolvedValue({
    buffer: Buffer.from('%PDF-1.4'),
    nomeDoArquivo: 'orcamento.pdf',
  });
});

const DA_OPORTUNIDADE = [
  ['GET', NEGOCIO, undefined, () => painel.buscarPainelDaOportunidade],
  ['PUT', NEGOCIO, { expectedUpdatedAt: VERSAO }, () => oportunidades.editarOportunidade],
  ['POST', `${NEGOCIO}/arquivar`, undefined, () => oportunidades.definirArquivamentoDaOportunidade],
  [
    'POST',
    `${NEGOCIO}/desarquivar`,
    undefined,
    () => oportunidades.definirArquivamentoDaOportunidade,
  ],
  ['POST', `${NEGOCIO}/excluir`, undefined, () => oportunidades.definirLixeiraDaOportunidade],
  ['POST', `${NEGOCIO}/restaurar`, undefined, () => oportunidades.definirLixeiraDaOportunidade],
  ['PATCH', `${NEGOCIO}/status`, { status: 'novo' }, () => oportunidades.mudarStatusDaOportunidade],
  [
    'POST',
    `${NEGOCIO}/mover-funil`,
    { pipelineId: OUTRO, status: 'novo' },
    () => oportunidades.moverOportunidadeParaOutroFunil,
  ],
];

const DO_ORCAMENTO = [
  ['GET', ORCAMENTO, undefined, () => orcamentos.obterOrcamento],
  ['DELETE', ORCAMENTO, undefined, () => orcamentos.excluirOrcamento],
  [
    'POST',
    `${ORCAMENTO}/situacao`,
    { situacao: 'enviado', versao: 1 },
    () => orcamentos.mudarSituacaoDoOrcamento,
  ],
  ['GET', `${ORCAMENTO}/historico`, undefined, () => orcamentos.listarHistorico],
  ['GET', `${ORCAMENTO}/pdf`, undefined, () => pdf.baixarPdfDoOrcamento],
];

const LISTA = [['GET', '/crm/oportunidades', undefined, () => lista.listarOportunidades]];

describe.each([...LISTA, ...DA_OPORTUNIDADE])('%s %s: acesso', (method, url, payload, servico) => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method, url, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(servico()).not.toHaveBeenCalled();
  });

  it('sem o módulo CRM → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
    expect(servico()).not.toHaveBeenCalled();
  });
});

describe.each(DO_ORCAMENTO)('%s %s: acesso', (method, url, payload, servico) => {
  it('sem token → 401', async () => {
    const resposta = await app.inject({ method, url, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    expect(servico()).not.toHaveBeenCalled();
  });

  it('sem o módulo CRM → 403 MODULE_NOT_ENABLED', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
    expect(servico()).not.toHaveBeenCalled();
  });

  it('sem a flag → 403 FEATURE_NOT_ENABLED', async () => {
    findManyFeatures.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(servico()).not.toHaveBeenCalled();
  });
});

describe('oportunidades: sucesso', () => {
  it('lista com os padrões da consulta e o papel do token', async () => {
    const resposta = await pedir('GET', '/crm/oportunidades?busca=', undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(lista.listarOportunidades).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ busca: undefined, pagina: 1 }),
      { papel: 'OPERADOR' },
    );
  });

  it('abre o painel', async () => {
    const resposta = await pedir('GET', NEGOCIO, undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(painel.buscarPainelDaOportunidade).toHaveBeenCalledWith(TENANT, ID, {
      papel: 'OPERADOR',
    });
  });

  it('edita com o autor do token', async () => {
    const corpo = { titulo: 'Novo', expectedUpdatedAt: VERSAO };
    const resposta = await pedir('PUT', NEGOCIO, corpo, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(oportunidades.editarOportunidade).toHaveBeenCalledWith(TENANT, ID, corpo, 'u-op', {
      papel: 'OPERADOR',
    });
  });

  it.each([
    ['arquivar', 'definirArquivamentoDaOportunidade', true],
    ['desarquivar', 'definirArquivamentoDaOportunidade', false],
    ['excluir', 'definirLixeiraDaOportunidade', true],
    ['restaurar', 'definirLixeiraDaOportunidade', false],
  ])('%s', async (acao, funcao, valor) => {
    const resposta = await pedir('POST', `${NEGOCIO}/${acao}`, undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(oportunidades[funcao]).toHaveBeenCalledWith(TENANT, ID, valor, 'u-op', {
      papel: 'OPERADOR',
    });
  });

  it('muda a etapa e move de funil', async () => {
    const etapa = await pedir('PATCH', `${NEGOCIO}/status`, { status: 'novo' });
    const funil = await pedir('POST', `${NEGOCIO}/mover-funil`, {
      pipelineId: OUTRO,
      status: 'novo',
    });

    expect(etapa.statusCode).toBe(HTTP_STATUS.OK);
    expect(funil.statusCode).toBe(HTTP_STATUS.OK);

    expect(oportunidades.mudarStatusDaOportunidade).toHaveBeenCalledWith(
      TENANT,
      ID,
      { status: 'novo' },
      'u-dono',
      { papel: 'DONO' },
    );

    expect(oportunidades.moverOportunidadeParaOutroFunil).toHaveBeenCalledWith(
      TENANT,
      ID,
      { pipelineId: OUTRO, status: 'novo' },
      'u-dono',
      { papel: 'DONO' },
    );
  });
});

describe('um orçamento: sucesso', () => {
  const alvo = { dealId: ID, orcamentoId: OUTRO };
  const autor = { usuarioId: 'u-op', papel: 'OPERADOR' };

  it('lê e exclui', async () => {
    const leitura = await pedir('GET', ORCAMENTO, undefined, tokenOperador);
    const exclusao = await pedir('DELETE', ORCAMENTO, undefined, tokenOperador);

    expect(leitura.statusCode).toBe(HTTP_STATUS.OK);
    expect(exclusao.statusCode).toBe(HTTP_STATUS.OK);
    expect(orcamentos.obterOrcamento).toHaveBeenCalledWith(TENANT, alvo);
    expect(orcamentos.excluirOrcamento).toHaveBeenCalledWith(TENANT, alvo, autor);
  });

  it('muda a situação', async () => {
    const resposta = await pedir(
      'POST',
      `${ORCAMENTO}/situacao`,
      { situacao: 'aceito', versao: 2 },
      tokenOperador,
    );

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(orcamentos.mudarSituacaoDoOrcamento).toHaveBeenCalledWith(
      TENANT,
      alvo,
      { situacao: 'aceito', versao: 2, excederTeto: false },
      autor,
    );
  });

  it('lê o histórico com o limite pedido', async () => {
    const resposta = await pedir('GET', `${ORCAMENTO}/historico?limite=5`);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(orcamentos.listarHistorico).toHaveBeenCalledWith(TENANT, alvo, { limite: 5 });
  });

  it('baixa o PDF como anexo, sem cache', async () => {
    const resposta = await pedir('GET', `${ORCAMENTO}/pdf`, undefined, tokenOperador);

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.headers['content-type']).toBe('application/pdf');
    expect(resposta.headers['content-disposition']).toBe('attachment; filename="orcamento.pdf"');
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(pdf.baixarPdfDoOrcamento).toHaveBeenCalledWith(TENANT, alvo, autor);
  });
});

describe('visibilidade por funil', () => {
  it.each([...DA_OPORTUNIDADE, ...DO_ORCAMENTO])(
    '%s %s: oculto → 404 e o service não roda',
    async (method, url, payload, servico) => {
      const oculto = erroNaoEncontrado('oculto');

      visibilidade.garantirPessoaVisivel.mockRejectedValue(oculto);
      visibilidade.garantirOportunidadeVisivel.mockRejectedValue(oculto);

      const resposta = await pedir(method, url, payload, tokenOperador);

      expect(resposta.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
      expect(servico()).not.toHaveBeenCalled();
    },
  );
});

describe('validação na borda', () => {
  it.each([
    ['GET', '/crm/oportunidades?pagina=0'],
    ['GET', '/crm/oportunidades?pipelineId=abc'],
    ['GET', '/crm/oportunidades/abc'],
    ['PUT', NEGOCIO, {}],
    ['PUT', NEGOCIO, { expectedUpdatedAt: VERSAO, status: 'novo' }],
    ['POST', '/crm/oportunidades/abc/arquivar'],
    ['POST', '/crm/oportunidades/abc/desarquivar'],
    ['POST', '/crm/oportunidades/abc/excluir'],
    ['POST', '/crm/oportunidades/abc/restaurar'],
    ['PATCH', `${NEGOCIO}/status`, {}],
    ['POST', `${NEGOCIO}/mover-funil`, { status: 'novo' }],
    ['GET', `${NEGOCIO}/orcamentos/abc`],
    ['DELETE', `${NEGOCIO}/orcamentos/abc`],
    ['POST', `${ORCAMENTO}/situacao`, { situacao: 'rascunho', versao: 1 }],
    ['POST', `${ORCAMENTO}/situacao`, { situacao: 'enviado' }],
    ['GET', `${ORCAMENTO}/historico?limite=0`],
    ['GET', `${NEGOCIO}/orcamentos/abc/pdf`],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
