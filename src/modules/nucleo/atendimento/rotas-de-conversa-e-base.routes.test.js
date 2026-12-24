/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
/**
 * @file Rotas da biblioteca de arquivos, qualidade do canal, base de conhecimento, ações da
 * conversa, expurgo e campos de template que não tinham teste de rota: sucesso, papel, flag,
 * módulo, validação na borda e o tenant do token. Services mockados.
 */
import { Buffer } from 'node:buffer';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as arquivos from './arquivos-enviaveis/services/arquivos-enviaveis.service.js';
import * as fonte from './bot/auditoria/services/fonte-da-resposta.service.js';
import * as documentos from './conhecimento/documentos/services/documentos.service.js';
import * as importacao from './conhecimento/documentos/services/importacao.service.js';
import * as trechos from './conhecimento/documentos/services/trechos.service.js';
import * as lacunas from './conhecimento/lacunas/services/lacunas.service.js';
import { ATENDIMENTO_FEATURES } from './constants.js';
import * as expurgo from './expurgo/services/expurgo.service.js';
import * as aprovacao from './ferramentas/services/aprovacao.service.js';
import * as situacao from './inbox/services/situacao.service.js';
import * as notas from './notas-internas/services/notas-internas.service.js';
import * as qualidade from './qualidade/services/qualidade.service.js';
import * as campos from './templates/services/campos.service.js';
import * as resumo from './transbordo/services/resumo.service.js';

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

vi.mock('./arquivos-enviaveis/services/arquivos-enviaveis.service.js', async (original) => ({
  ...(await original()),
  auditoriaDaBiblioteca: vi.fn(),
  editarArquivoEnviavel: vi.fn(),
  enviarDaBiblioteca: vi.fn(),
  enviarParaABiblioteca: vi.fn(),
  listarBiblioteca: vi.fn(),
  obterArquivoEnviavel: vi.fn(),
  removerDaBiblioteca: vi.fn(),
  urlDoArquivoEnviavel: vi.fn(),
}));

vi.mock('./bot/auditoria/services/fonte-da-resposta.service.js', async (original) => ({
  ...(await original()),
  consultarFonteDaResposta: vi.fn(),
}));

vi.mock('./conhecimento/documentos/services/importacao.service.js', async (original) => ({
  ...(await original()),
  importarPagina: vi.fn(),
  reimportarPagina: vi.fn(),
}));

vi.mock('./conhecimento/documentos/services/documentos.service.js', async (original) => ({
  ...(await original()),
  editarConfiguracaoDoDocumento: vi.fn(),
}));

vi.mock('./conhecimento/documentos/services/trechos.service.js', async (original) => ({
  ...(await original()),
  editarValidadeDoTrecho: vi.fn(),
  listarAuditoriaDosDocumentos: vi.fn(),
  listarTrechosDoDocumento: vi.fn(),
}));

vi.mock('./conhecimento/lacunas/services/lacunas.service.js', async (original) => ({
  ...(await original()),
  criarDocumentoDaLacuna: vi.fn(),
}));

vi.mock('./expurgo/services/expurgo.service.js', async (original) => ({
  ...(await original()),
  definirExpurgo: vi.fn(),
}));

vi.mock('./ferramentas/services/aprovacao.service.js', async (original) => ({
  ...(await original()),
  aprovarChamada: vi.fn(),
  listarChamadas: vi.fn(),
}));

vi.mock('./inbox/services/situacao.service.js', async (original) => ({
  ...(await original()),
  alterarSituacaoDaConversa: vi.fn(),
}));

vi.mock('./notas-internas/services/notas-internas.service.js', async (original) => ({
  ...(await original()),
  listarVersoesDaNota: vi.fn(),
}));

vi.mock('./qualidade/services/qualidade.service.js', async (original) => ({
  ...(await original()),
  listarQualidadeDosCanais: vi.fn(),
  retomarEnviosAutomaticos: vi.fn(),
  verificarQualidadeDoCanal: vi.fn(),
}));

vi.mock('./templates/services/campos.service.js', async (original) => ({
  ...(await original()),
  listarCamposDoTemplate: vi.fn(),
}));

vi.mock('./transbordo/services/resumo.service.js', async (original) => ({
  ...(await original()),
  gerarResumoComIA: vi.fn(),
}));

const SERVICES = [
  arquivos,
  fonte,
  importacao,
  documentos,
  trechos,
  lacunas,
  expurgo,
  aprovacao,
  situacao,
  notas,
  qualidade,
  campos,
  resumo,
];

const TENANT = '00000000-0000-4000-8000-000000000001';
const ID = '00000000-0000-4000-8000-0000000000a1';
const ARQUIVOS = '/atendimento/arquivos-enviaveis';
const CANAIS = '/atendimento/canais';
const DOCUMENTOS = '/atendimento/conhecimento/documentos';
const CONVERSA = `/atendimento/conversas/${ID}`;
const LACUNA = `/atendimento/conhecimento/lacunas/${ID}/documento`;
const FRONTEIRA = 'xBORDAx';

const DONO = ['DONO'];
const GESTAO = ['DONO', 'MASTER'];
const EQUIPE = ['DONO', 'OPERADOR'];
const TODOS = ['DONO', 'MASTER', 'OPERADOR'];

const MULTIPART = Buffer.from(
  `--${FRONTEIRA}\r\nContent-Disposition: form-data; name="quandoEnviar"\r\n\r\nao pedir\r\n` +
    `--${FRONTEIRA}\r\nContent-Disposition: form-data; name="arquivo"; filename="a.pdf"\r\n` +
    `Content-Type: application/pdf\r\n\r\n%PDF\r\n--${FRONTEIRA}--\r\n`,
);

const EXPURGO = { ligado: false, mesesConversa: 12, mesesMidia: 6 };
const CONFIG_DOCUMENTO = { validoAte: null, arquivado: false, categoria: 'geral' };

const INBOX = ATENDIMENTO_FEATURES.INBOX;
const IA = ATENDIMENTO_FEATURES.IA;
const CANAL = ATENDIMENTO_FEATURES.CANAL_WHATSAPP;

// [método, url, papéis aceitos, flag (null = sem flag), corpo, service chamado]
const ROTAS = [
  ['POST', ARQUIVOS, DONO, INBOX, MULTIPART, () => arquivos.enviarParaABiblioteca],
  ['GET', ARQUIVOS, EQUIPE, INBOX, undefined, () => arquivos.listarBiblioteca],
  ['GET', `${ARQUIVOS}/auditoria`, DONO, INBOX, undefined, () => arquivos.auditoriaDaBiblioteca],
  ['GET', `${ARQUIVOS}/${ID}`, EQUIPE, INBOX, undefined, () => arquivos.obterArquivoEnviavel],
  ['GET', `${ARQUIVOS}/${ID}/url`, EQUIPE, INBOX, undefined, () => arquivos.urlDoArquivoEnviavel],
  ['PATCH', `${ARQUIVOS}/${ID}`, DONO, INBOX, { nome: 'n' }, () => arquivos.editarArquivoEnviavel],
  ['DELETE', `${ARQUIVOS}/${ID}`, DONO, INBOX, undefined, () => arquivos.removerDaBiblioteca],
  [
    'POST',
    `${ARQUIVOS}/${ID}/enviar`,
    EQUIPE,
    INBOX,
    { conversaId: ID },
    () => arquivos.enviarDaBiblioteca,
  ],
  [
    'GET',
    `${CANAIS}/qualidade`,
    GESTAO,
    CANAL,
    undefined,
    () => qualidade.listarQualidadeDosCanais,
  ],
  [
    'POST',
    `${CANAIS}/${ID}/qualidade/verificar`,
    GESTAO,
    CANAL,
    undefined,
    () => qualidade.verificarQualidadeDoCanal,
  ],
  [
    'POST',
    `${CANAIS}/${ID}/qualidade/retomar`,
    DONO,
    CANAL,
    undefined,
    () => qualidade.retomarEnviosAutomaticos,
  ],
  [
    'PUT',
    `${DOCUMENTOS}/${ID}`,
    DONO,
    IA,
    CONFIG_DOCUMENTO,
    () => documentos.editarConfiguracaoDoDocumento,
  ],
  [
    'POST',
    `${DOCUMENTOS}/${ID}/reimportar`,
    DONO,
    IA,
    undefined,
    () => importacao.reimportarPagina,
  ],
  [
    'GET',
    `${DOCUMENTOS}/${ID}/trechos`,
    DONO,
    IA,
    undefined,
    () => trechos.listarTrechosDoDocumento,
  ],
  [
    'PUT',
    `${DOCUMENTOS}/${ID}/trechos/${ID}`,
    DONO,
    IA,
    { validoAte: '2030-12-31' },
    () => trechos.editarValidadeDoTrecho,
  ],
  [
    'GET',
    `${DOCUMENTOS}/auditoria`,
    DONO,
    IA,
    undefined,
    () => trechos.listarAuditoriaDosDocumentos,
  ],
  [
    'POST',
    `${DOCUMENTOS}/importar-url`,
    DONO,
    IA,
    { url: 'https://exemplo.test/pagina' },
    () => importacao.importarPagina,
  ],
  ['POST', LACUNA, DONO, IA, { titulo: 't', texto: 'r' }, () => lacunas.criarDocumentoDaLacuna],
  ['GET', `${CONVERSA}/ferramentas`, TODOS, INBOX, undefined, () => aprovacao.listarChamadas],
  // O MASTER passa pela rota e é recusado no service (aqui simulado).
  [
    'POST',
    `${CONVERSA}/ferramentas/${ID}/aprovar`,
    TODOS,
    INBOX,
    undefined,
    () => aprovacao.aprovarChamada,
  ],
  [
    'GET',
    `${CONVERSA}/mensagens/${ID}/fonte`,
    EQUIPE,
    INBOX,
    undefined,
    () => fonte.consultarFonteDaResposta,
  ],
  [
    'GET',
    `${CONVERSA}/notas/${ID}/versoes`,
    TODOS,
    INBOX,
    undefined,
    () => notas.listarVersoesDaNota,
  ],
  [
    'POST',
    `${CONVERSA}/resumo-do-transbordo`,
    EQUIPE,
    INBOX,
    undefined,
    () => resumo.gerarResumoComIA,
  ],
  [
    'PATCH',
    `${CONVERSA}/situacao`,
    EQUIPE,
    INBOX,
    { acao: 'resolver' },
    () => situacao.alterarSituacaoDaConversa,
  ],
  ['PUT', '/atendimento/expurgo', DONO, null, EXPURGO, () => expurgo.definirExpurgo],
  [
    'GET',
    '/atendimento/templates/campos',
    GESTAO,
    CANAL,
    undefined,
    () => campos.listarCamposDoTemplate,
  ],
];

let app;
let tokens;

const pedir = (method, url, payload, papel = 'DONO') =>
  app.inject({
    method,
    url,
    payload,
    headers: {
      authorization: `Bearer ${tokens[papel]}`,
      ...(Buffer.isBuffer(payload)
        ? { 'content-type': `multipart/form-data; boundary=${FRONTEIRA}` }
        : {}),
    },
  });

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

  tokens = Object.fromEntries(
    TODOS.map((role) => [
      role,
      signAccessToken(app, { tenantId: TENANT, userId: `u-${role}`, role }),
    ]),
  );
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  findManyModulos.mockResolvedValue([{ moduleKey: 'atendimento' }]);

  findManyFeatures.mockResolvedValue(
    Object.values(ATENDIMENTO_FEATURES).map((featureKey) => ({ featureKey })),
  );

  for (const modulo of SERVICES) {
    for (const funcao of Object.values(modulo).filter((item) => vi.isMockFunction(item))) {
      funcao.mockResolvedValue({});
    }
  }

  vi.mocked(campos.listarCamposDoTemplate).mockResolvedValue([
    { chave: 'cidade', rotulo: 'Cidade', tipo: 'texto', interno: 'nao-sai' },
  ]);
});

describe.each(ROTAS)('%s %s', (method, url, papeis, flag, payload, service) => {
  it('aceita o papel permitido e chama o service com o tenant do token', async () => {
    for (const papel of papeis) {
      const resposta = await pedir(method, url, payload, papel);

      expect(resposta.statusCode, `${papel}: ${resposta.body}`).toBeLessThan(
        HTTP_STATUS.BAD_REQUEST,
      );
    }

    expect(service()).toHaveBeenCalledTimes(papeis.length);
    expect(JSON.stringify(service().mock.calls[0])).toContain(TENANT);
  });

  it('nega os demais papéis', async () => {
    for (const papel of TODOS.filter((item) => !papeis.includes(item))) {
      const resposta = await pedir(method, url, payload, papel);

      expect(resposta.json().error.code, papel).toBe(ERROR_CODES.FORBIDDEN);
    }

    expect(service()).not.toHaveBeenCalled();
  });

  it('sem o módulo → 403', async () => {
    findManyModulos.mockResolvedValue([]);

    const resposta = await pedir(method, url, payload);

    expect(resposta.json().error.code).toBe(ERROR_CODES.MODULE_NOT_ENABLED);
    expect(service()).not.toHaveBeenCalled();
  });

  it.runIf(flag)('com a flag da rota desligada → 403', async () => {
    findManyFeatures.mockResolvedValue(
      Object.values(ATENDIMENTO_FEATURES)
        .filter((chave) => chave !== flag)
        .map((featureKey) => ({ featureKey })),
    );

    const resposta = await pedir(method, url, payload);

    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(service()).not.toHaveBeenCalled();
  });
});

describe('o que chega ao service e o que sai', () => {
  it('o upload leva o arquivo, os campos e o autor, e responde 201', async () => {
    const resposta = await pedir('POST', ARQUIVOS, MULTIPART);

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    const [[envio]] = vi.mocked(arquivos.enviarParaABiblioteca).mock.calls;

    expect(envio).toMatchObject({ usuarioId: 'u-DONO', quandoEnviar: 'ao pedir' });
    expect(envio.arquivo.nome).toBe('a.pdf');
  });

  it('importar URL: 201 se criou, 200 se já existia', async () => {
    const corpo = { url: 'https://exemplo.test/pagina' };

    vi.mocked(importacao.importarPagina).mockResolvedValueOnce({ criado: true });
    vi.mocked(importacao.importarPagina).mockResolvedValueOnce({ criado: false });

    expect((await pedir('POST', `${DOCUMENTOS}/importar-url`, corpo)).statusCode).toBe(
      HTTP_STATUS.CREATED,
    );

    expect((await pedir('POST', `${DOCUMENTOS}/importar-url`, corpo)).statusCode).toBe(
      HTTP_STATUS.OK,
    );
  });

  it('templates/campos devolve só chave, rótulo e tipo', async () => {
    const resposta = await pedir('GET', '/atendimento/templates/campos');

    expect(resposta.json().data).toEqual([{ chave: 'cidade', rotulo: 'Cidade', tipo: 'texto' }]);
  });
});

describe('validação na borda', () => {
  it.each([
    ['POST', ARQUIVOS, { nome: 'sem multipart' }],
    ['GET', `${ARQUIVOS}?estado=x`],
    ['GET', `${ARQUIVOS}/auditoria?arquivoId=abc`],
    ['GET', `${ARQUIVOS}/abc`],
    ['GET', `${ARQUIVOS}/abc/url`],
    ['PATCH', `${ARQUIVOS}/${ID}`, {}],
    ['PATCH', `${ARQUIVOS}/${ID}`, { nome: 'n', tenantId: ID }],
    ['DELETE', `${ARQUIVOS}/abc`],
    ['POST', `${ARQUIVOS}/${ID}/enviar`, {}],
    ['POST', `${CANAIS}/abc/qualidade/verificar`],
    ['POST', `${CANAIS}/abc/qualidade/retomar`],
    ['PUT', `${DOCUMENTOS}/${ID}`, { ...CONFIG_DOCUMENTO, categoria: 'x' }],
    ['POST', `${DOCUMENTOS}/abc/reimportar`],
    ['GET', `${DOCUMENTOS}/abc/trechos`],
    ['PUT', `${DOCUMENTOS}/${ID}/trechos/${ID}`, { validoAte: '2026-02-30' }],
    ['GET', `${DOCUMENTOS}/auditoria?cursor=${'a'.repeat(201)}`],
    ['POST', `${DOCUMENTOS}/importar-url`, {}],
    ['POST', LACUNA, { titulo: '', texto: 'r' }],
    ['GET', '/atendimento/conversas/abc/ferramentas'],
    ['POST', `${CONVERSA}/ferramentas/abc/aprovar`],
    ['POST', `${CONVERSA}/ferramentas/${ID}/aprovar`, { extra: 1 }],
    ['GET', `${CONVERSA}/mensagens/abc/fonte`],
    ['GET', `${CONVERSA}/notas/abc/versoes`],
    ['POST', '/atendimento/conversas/abc/resumo-do-transbordo'],
    ['PATCH', `${CONVERSA}/situacao`, { acao: 'apagar' }],
    ['PATCH', `${CONVERSA}/situacao`, { acao: 'adiar', ate: '2030-01-01' }],
    ['PUT', '/atendimento/expurgo', { ...EXPURGO, mesesMidia: 24 }],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode, resposta.body).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
