/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
/**
 * @file Rotas de gestão do atendimento que não tinham teste de rota (assinatura, custos,
 * lembretes, lista de espera, pesquisa, pontuação, SLA, exportação do titular, histórico da
 * pessoa, moderação e formulários da conversa): flag, módulo, papel, validação na borda e o
 * tenant que chega ao service. Services mockados.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as assinatura from './assinatura/services/assinatura.service.js';
import { ATENDIMENTO_FEATURES } from './constants.js';
import * as custos from './custos/services/custos.service.js';
import * as exportacao from './exportacao-do-titular/services/exportacao-do-titular.service.js';
import * as formularios from './formularios/services/formularios-da-conversa.service.js';
import * as historico from './historico-da-pessoa/services/historico-da-pessoa.service.js';
import * as lembretes from './lembretes/services/configuracao.service.js';
import * as estado from './lembretes/services/estado-da-reserva.service.js';
import * as espera from './lista-de-espera/services/configuracao.service.js';
import * as moderacao from './moderacao/services/moderacao.service.js';
import * as pesquisa from './pesquisa-de-satisfacao/services/pesquisa.service.js';
import * as pontuacao from './pontuacao/services/pontuacao.service.js';
import * as sla from './sla/services/sla.service.js';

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

vi.mock('./assinatura/services/assinatura.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  definirPadraoDaAssinatura: vi.fn(),
  definirPreferenciaDaAssinatura: vi.fn(),
  obterAssinatura: vi.fn(),
}));

vi.mock('./custos/services/custos.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterCustosMensais: vi.fn(),
}));

vi.mock('./lembretes/services/configuracao.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  definirConfiguracaoDosLembretes: vi.fn(),
  obterConfiguracaoDosLembretes: vi.fn(),
}));

vi.mock('./lembretes/services/estado-da-reserva.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  estadoDosLembretesPorReserva: vi.fn(),
}));

vi.mock('./lista-de-espera/services/configuracao.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  definirConfiguracaoDaListaDeEspera: vi.fn(),
  obterConfiguracaoDaListaDeEspera: vi.fn(),
}));

vi.mock('./pesquisa-de-satisfacao/services/pesquisa.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterConfiguracaoDaPesquisa: vi.fn(),
  obterPesquisaDaConversa: vi.fn(),
  resumoDaPesquisa: vi.fn(),
  salvarConfiguracaoDaPesquisa: vi.fn(),
}));

vi.mock('./pontuacao/services/pontuacao.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterConfiguracaoDaPontuacao: vi.fn(),
  preverConfiguracaoDaPontuacao: vi.fn(),
  salvarConfiguracaoDaPontuacao: vi.fn(),
}));

vi.mock('./sla/services/sla.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  definirSla: vi.fn(),
  obterSla: vi.fn(),
}));

vi.mock(
  './exportacao-do-titular/services/exportacao-do-titular.service.js',
  async (importOriginal) => ({
    ...(await importOriginal()),
    baixarExportacao: vi.fn(),
    consultarExportacao: vi.fn(),
    listarExportacoes: vi.fn(),
    solicitarExportacao: vi.fn(),
  }),
);

vi.mock(
  './historico-da-pessoa/services/historico-da-pessoa.service.js',
  async (importOriginal) => ({
    ...(await importOriginal()),
    consultarHistoricoDaPessoa: vi.fn(),
  }),
);

vi.mock('./moderacao/services/moderacao.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  definirBloqueioDaConversa: vi.fn(),
  lerBloqueioDaConversa: vi.fn(),
  marcarMensagemOfensiva: vi.fn(),
}));

vi.mock('./formularios/services/formularios-da-conversa.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  enviarFormularioPelaConversa: vi.fn(),
  listarFormulariosDaConversa: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ID = '00000000-0000-0000-0000-0000000000a1';
const CONVERSA = `/atendimento/conversas/${ID}`;
const EXPORTACOES = `/atendimento/pessoas/${ID}/exportacoes`;
const PESQUISA = '/atendimento/configuracoes/pesquisa-de-satisfacao';
const PONTUACAO = '/atendimento/configuracoes/pontuacao';
const LEMBRETES = '/atendimento/lembretes/configuracao';
const ESPERA = '/atendimento/lista-de-espera/configuracao';

const DONO = ['DONO'];
const GESTAO = ['DONO', 'MASTER'];
const EQUIPE = ['DONO', 'OPERADOR'];
const TODOS = ['DONO', 'MASTER', 'OPERADOR'];

const CONFIG_ESPERA = { avisosAtivos: false, lote: 1, janelaRespostaMinutos: 60, validadeDias: 30 };

// [método, url, papéis aceitos, corpo, service chamado]. Sem flag: `custos`.
const ROTAS = [
  ['GET', '/atendimento/assinatura', TODOS, undefined, () => assinatura.obterAssinatura],
  [
    'PUT',
    '/atendimento/assinatura',
    DONO,
    { ativa: true },
    () => assinatura.definirPadraoDaAssinatura,
  ],
  [
    'PUT',
    '/atendimento/assinatura/minha',
    EQUIPE,
    { ativa: null },
    () => assinatura.definirPreferenciaDaAssinatura,
  ],
  ['GET', '/atendimento/custos', GESTAO, undefined, () => custos.obterCustosMensais],
  ['GET', LEMBRETES, DONO, undefined, () => lembretes.obterConfiguracaoDosLembretes],
  [
    'PUT',
    LEMBRETES,
    DONO,
    { lembrete: 'desligado', confirmacaoAtiva: false },
    () => lembretes.definirConfiguracaoDosLembretes,
  ],
  [
    'GET',
    `/atendimento/lembretes/reservas?ids=${ID}`,
    EQUIPE,
    undefined,
    () => estado.estadoDosLembretesPorReserva,
  ],
  ['GET', ESPERA, DONO, undefined, () => espera.obterConfiguracaoDaListaDeEspera],
  ['PUT', ESPERA, DONO, CONFIG_ESPERA, () => espera.definirConfiguracaoDaListaDeEspera],
  ['GET', PESQUISA, DONO, undefined, () => pesquisa.obterConfiguracaoDaPesquisa],
  ['GET', `${PESQUISA}/resumo`, DONO, undefined, () => pesquisa.resumoDaPesquisa],
  [
    'GET',
    `${CONVERSA}/pesquisa-de-satisfacao`,
    EQUIPE,
    undefined,
    () => pesquisa.obterPesquisaDaConversa,
  ],
  ['GET', PONTUACAO, EQUIPE, undefined, () => pontuacao.obterConfiguracaoDaPontuacao],
  [
    'PUT',
    PONTUACAO,
    DONO,
    { pesos: {}, faixas: {} },
    () => pontuacao.salvarConfiguracaoDaPontuacao,
  ],
  [
    'POST',
    `${PONTUACAO}/previa`,
    DONO,
    { pesos: {}, faixas: {} },
    () => pontuacao.preverConfiguracaoDaPontuacao,
  ],
  ['GET', '/atendimento/sla', GESTAO, undefined, () => sla.obterSla],
  ['PUT', '/atendimento/sla', DONO, { prazoMinutos: null }, () => sla.definirSla],
  ['POST', EXPORTACOES, DONO, undefined, () => exportacao.solicitarExportacao],
  ['GET', EXPORTACOES, DONO, undefined, () => exportacao.listarExportacoes],
  ['GET', `${EXPORTACOES}/${ID}`, DONO, undefined, () => exportacao.consultarExportacao],
  ['GET', `${EXPORTACOES}/${ID}/download`, DONO, undefined, () => exportacao.baixarExportacao],
  [
    'GET',
    `/atendimento/pessoas/${ID}/historico`,
    EQUIPE,
    undefined,
    () => historico.consultarHistoricoDaPessoa,
  ],
  ['GET', `${CONVERSA}/contato/bloqueio`, TODOS, undefined, () => moderacao.lerBloqueioDaConversa],
  [
    'PUT',
    `${CONVERSA}/contato/bloqueio`,
    EQUIPE,
    { bloqueado: true },
    () => moderacao.definirBloqueioDaConversa,
  ],
  [
    'PUT',
    `/atendimento/mensagens/${ID}/ofensiva`,
    EQUIPE,
    { ofensiva: true },
    () => moderacao.marcarMensagemOfensiva,
  ],
  [
    'POST',
    `${CONVERSA}/formularios`,
    EQUIPE,
    { formularioId: ID },
    () => formularios.enviarFormularioPelaConversa,
  ],
  [
    'GET',
    `${CONVERSA}/formularios`,
    EQUIPE,
    undefined,
    () => formularios.listarFormulariosDaConversa,
  ],
];

let app;
let tokens;

const pedir = (method, url, payload, papel = 'DONO') =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${tokens[papel]}` } });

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

  for (const modulo of [
    assinatura,
    custos,
    lembretes,
    estado,
    espera,
    pesquisa,
    pontuacao,
    sla,
    exportacao,
    historico,
    moderacao,
    formularios,
  ]) {
    for (const funcao of Object.values(modulo).filter((item) => vi.isMockFunction(item))) {
      funcao.mockResolvedValue({});
    }
  }
});

describe.each(ROTAS)('%s %s', (method, url, papeis, payload, service) => {
  it('aceita o papel permitido e chama o service com o tenant do token', async () => {
    for (const papel of papeis) {
      const resposta = await pedir(method, url, payload, papel);

      expect(resposta.statusCode, `${papel}: ${resposta.body}`).toBeLessThan(
        HTTP_STATUS.BAD_REQUEST,
      );
    }

    expect(JSON.stringify(service().mock.calls[0][0])).toContain(TENANT);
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
});

describe('flags desligadas', () => {
  it.each(ROTAS.filter(([, url]) => url !== '/atendimento/custos'))(
    '%s %s → 403 FEATURE_NOT_ENABLED',
    async (method, url, _, payload, service) => {
      findManyFeatures.mockResolvedValue([]);

      const resposta = await pedir(method, url, payload);

      expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
      expect(service()).not.toHaveBeenCalled();
    },
  );
});

describe('validação na borda', () => {
  it.each([
    ['PUT', '/atendimento/assinatura', { ativa: 'sim' }],
    ['PUT', '/atendimento/assinatura/minha', {}],
    ['GET', '/atendimento/custos?meses=0'],
    ['PUT', LEMBRETES, {}],
    ['GET', '/atendimento/lembretes/reservas?ids=abc'],
    ['PUT', ESPERA, { ...CONFIG_ESPERA, tenantId: ID }],
    ['PUT', PESQUISA, {}],
    ['GET', `${PESQUISA}/resumo?dias=1234`],
    ['GET', '/atendimento/conversas/abc/pesquisa-de-satisfacao'],
    ['PUT', PONTUACAO, { tenantId: ID }],
    ['POST', `${PONTUACAO}/previa`, { tenantId: ID }],
    ['PUT', '/atendimento/sla', {}],
    ['POST', '/atendimento/pessoas/abc/exportacoes'],
    ['GET', `${EXPORTACOES}/abc`],
    ['GET', `/atendimento/pessoas/${ID}/historico?limite=0`],
    ['PUT', `${CONVERSA}/contato/bloqueio`, {}],
    ['PUT', `/atendimento/mensagens/abc/ofensiva`, { ofensiva: true }],
    ['POST', `${CONVERSA}/formularios`, {}],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
