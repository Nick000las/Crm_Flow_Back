/* eslint-disable no-magic-numbers -- códigos e valores literais nos casos */
/**
 * @file Rotas de `/atendimento/configuracao/…` e a da pesquisa de satisfação no app inteiro:
 * flag, módulo, papel, validação na borda e o que chega ao service. Services mockados.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as politicas from './bot/politicas/services/politicas.service.js';
import * as prazo from './bot/prazo/services/prazo.service.js';
import { ATENDIMENTO_FEATURES } from './constants.js';
import * as ferramentas from './ferramentas/services/configuracao.service.js';
import * as gatilhos from './gatilhos-de-etapa/services/gatilhos.service.js';
import * as rascunhoDosGatilhos from './gatilhos-de-etapa/services/rascunho-dos-gatilhos.service.js';
import * as pesquisa from './pesquisa-de-satisfacao/services/pesquisa.service.js';
import * as rotinas from './rotinas/services/rascunhos.service.js';
import * as casos from './testes-do-bot/services/casos.service.js';
import * as execucao from './testes-do-bot/services/execucao.service.js';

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

vi.mock('./bot/politicas/services/politicas.service.js', async (importOriginal) => {
  const original = await importOriginal();

  return {
    ...original,
    obterPoliticas: vi.fn(),
    // Real por padrão: o 400 vem do esquema da chave, antes de qualquer banco.
    definirPoliticas: vi.fn(original.definirPoliticas),
  };
});

vi.mock('./bot/prazo/services/prazo.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterConfigDoPrazo: vi.fn(),
}));

vi.mock('./ferramentas/services/configuracao.service.js', async (importOriginal) => {
  const original = await importOriginal();

  return {
    ...original,
    definirAutonomiaDaFerramenta: vi.fn(),
    definirModoObservacao: vi.fn(),
    listarConfiguracaoDeFerramentas: vi.fn(),
    listarHistoricoDaAutonomia: vi.fn(),
    // Real por padrão: o 400 vem do esquema da chave, antes de qualquer banco.
    definirTetoDeDesconto: vi.fn(original.definirTetoDeDesconto),
  };
});

vi.mock('./gatilhos-de-etapa/services/gatilhos.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterGatilhosDeEtapa: vi.fn(),
  salvarGatilhosDeEtapa: vi.fn(),
}));

vi.mock(
  './gatilhos-de-etapa/services/rascunho-dos-gatilhos.service.js',
  async (importOriginal) => ({
    ...(await importOriginal()),
    obterRascunhoDosGatilhos: vi.fn(),
  }),
);

vi.mock('./pesquisa-de-satisfacao/services/pesquisa.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  salvarConfiguracaoDaPesquisa: vi.fn(),
}));

vi.mock('./rotinas/services/rascunhos.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  descartarRascunho: vi.fn(),
  obterRascunho: vi.fn(),
}));

vi.mock('./testes-do-bot/services/casos.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  apagarCasoDoTenant: vi.fn(),
  definirAtivo: vi.fn(),
  editarCaso: vi.fn(),
  listarCasos: vi.fn(),
  obterCaso: vi.fn(),
}));

vi.mock('./testes-do-bot/services/execucao.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  estimarExecucao: vi.fn(),
  lerSituacaoDosTestes: vi.fn(),
  obterExecucao: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const USUARIO = 'u-DONO';
const ID = '00000000-0000-4000-8000-0000000000a1';
const CONFIG = '/atendimento/configuracao';
const TESTES = `${CONFIG}/testes-do-bot`;
const CASO = `${TESTES}/casos/${ID}`;
const ROTINA = `${CONFIG}/rotinas/${ID}/rascunho`;
const GATILHOS = `${CONFIG}/gatilhos-de-etapa`;
const PESQUISA = '/atendimento/configuracoes/pesquisa-de-satisfacao';

const TODOS = ['DONO', 'MASTER', 'OPERADOR'];
const DONO = ['DONO'];
const GESTAO = ['DONO', 'MASTER'];

const CORPO_DO_CASO = {
  titulo: 'Pergunta de preço',
  mensagens: [{ direcao: 'entrada', texto: 'Quanto custa?' }],
  esperado: { contem: ['R$'] },
};
const ATOR = { tenantId: TENANT, usuarioId: USUARIO, papel: 'DONO', origem: 'usuario' };
const TETO = { percentualMaximo: 10 };
const POLITICAS = {
  fechamento: { conduzirProximoPasso: true },
  geografia: { ligada: false, convitePresencial: false, cidades: [] },
};
const PERGUNTA = { ativo: true, texto: 'De 1 a 5, como foi o seu atendimento?' };

// [método, url, papéis aceitos, corpo, service chamado, argumentos esperados]
const ROTAS = [
  [
    'GET',
    `${CONFIG}/ferramentas`,
    GESTAO,
    undefined,
    () => ferramentas.listarConfiguracaoDeFerramentas,
    [TENANT],
  ],
  [
    'PUT',
    `${CONFIG}/ferramentas/mover_etapa`,
    DONO,
    { autonomia: 'sombra' },
    () => ferramentas.definirAutonomiaDaFerramenta,
    [TENANT, 'mover_etapa', { autonomia: 'sombra', usuarioId: USUARIO }],
  ],
  [
    'GET',
    `${CONFIG}/ferramentas/historico`,
    GESTAO,
    undefined,
    () => ferramentas.listarHistoricoDaAutonomia,
    [TENANT, { limite: 20 }],
  ],
  [
    'PUT',
    `${CONFIG}/observacao`,
    DONO,
    { ligado: true },
    () => ferramentas.definirModoObservacao,
    [ATOR, { ligado: true }],
  ],
  [
    'PUT',
    `${CONFIG}/teto-desconto`,
    DONO,
    TETO,
    () => ferramentas.definirTetoDeDesconto,
    [ATOR, TETO],
  ],
  ['GET', `${CONFIG}/politicas`, DONO, undefined, () => politicas.obterPoliticas, [TENANT]],
  [
    'PUT',
    `${CONFIG}/politicas`,
    DONO,
    POLITICAS,
    () => politicas.definirPoliticas,
    [ATOR, POLITICAS],
  ],
  ['GET', `${CONFIG}/prazo-aprovacao`, DONO, undefined, () => prazo.obterConfigDoPrazo, [TENANT]],
  ['GET', GATILHOS, GESTAO, undefined, () => gatilhos.obterGatilhosDeEtapa, [TENANT]],
  [
    'PUT',
    GATILHOS,
    DONO,
    { etapas: [], versaoAtual: 0 },
    () => gatilhos.salvarGatilhosDeEtapa,
    [ATOR, { etapas: [], versaoAtual: 0 }],
  ],
  [
    'GET',
    `${GATILHOS}/rascunho`,
    DONO,
    undefined,
    () => rascunhoDosGatilhos.obterRascunhoDosGatilhos,
    [TENANT],
  ],
  ['GET', ROTINA, DONO, undefined, () => rotinas.obterRascunho, [TENANT, ID]],
  ['DELETE', ROTINA, DONO, undefined, () => rotinas.descartarRascunho, [TENANT, ID]],
  ['GET', TESTES, DONO, undefined, () => execucao.lerSituacaoDosTestes, [TENANT]],
  ['GET', `${TESTES}/estimativa`, DONO, undefined, () => execucao.estimarExecucao, [TENANT]],
  ['GET', `${TESTES}/execucoes/${ID}`, DONO, undefined, () => execucao.obterExecucao, [TENANT, ID]],
  ['GET', `${TESTES}/casos`, DONO, undefined, () => casos.listarCasos, [TENANT]],
  ['GET', CASO, DONO, undefined, () => casos.obterCaso, [TENANT, ID]],
  [
    'PUT',
    CASO,
    DONO,
    { ...CORPO_DO_CASO, versao: 2 },
    () => casos.editarCaso,
    [
      TENANT,
      ID,
      {
        conteudo: expect.objectContaining({ titulo: CORPO_DO_CASO.titulo, ativo: true }),
        versao: 2,
        usuarioId: USUARIO,
      },
    ],
  ],
  [
    'PUT',
    `${CASO}/ativo`,
    DONO,
    { ativo: false },
    () => casos.definirAtivo,
    [TENANT, ID, false, USUARIO],
  ],
  ['DELETE', CASO, DONO, undefined, () => casos.apagarCasoDoTenant, [TENANT, ID]],
  ['PUT', PESQUISA, DONO, PERGUNTA, () => pesquisa.salvarConfiguracaoDaPesquisa, [ATOR, PERGUNTA]],
];

let app;
let tokens;

const pedir = (method, url, payload, papel = 'DONO') =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${tokens[papel]}` } });

const ligarFlags = (flags) =>
  findManyFeatures.mockResolvedValue(flags.map((featureKey) => ({ featureKey })));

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
  ligarFlags(Object.values(ATENDIMENTO_FEATURES));

  for (const [, , , , service] of ROTAS) {
    service().mockResolvedValue({ versao: 1 });
  }
});

describe.each(ROTAS)('%s %s', (method, url, papeis, payload, service, argumentos) => {
  it('aceita o papel permitido e entrega ao service o que veio do token e da borda', async () => {
    for (const papel of papeis) {
      const resposta = await pedir(method, url, payload, papel);

      expect(resposta.statusCode, `${papel}: ${resposta.body}`).toBe(HTTP_STATUS.OK);
    }

    expect(service().mock.calls[0]).toEqual(argumentos);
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

  it('com a flag desligada → 403', async () => {
    const flag = url === PESQUISA ? ATENDIMENTO_FEATURES.INBOX : ATENDIMENTO_FEATURES.IA;

    ligarFlags(Object.values(ATENDIMENTO_FEATURES).filter((item) => item !== flag));

    const resposta = await pedir(method, url, payload);

    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(service()).not.toHaveBeenCalled();
  });
});

describe('validação na borda', () => {
  it.each([
    ['PUT', `${CONFIG}/ferramentas/Nome-Ruim`, { autonomia: 'sombra' }],
    ['PUT', `${CONFIG}/ferramentas/mover_etapa`, { autonomia: 'sempre' }],
    ['GET', `${CONFIG}/ferramentas/historico?limite=101`],
    ['PUT', `${CONFIG}/observacao`, { ligado: 'sim' }],
    ['PUT', `${CONFIG}/observacao`, { ligado: true, tenantId: ID }],
    ['PUT', GATILHOS, { etapas: 'todas' }],
    ['PUT', GATILHOS, { etapas: [], tenantId: ID }],
    ['GET', `${CONFIG}/rotinas/abc/rascunho`],
    ['DELETE', `${CONFIG}/rotinas/abc/rascunho`],
    ['GET', `${TESTES}/execucoes/abc`],
    ['GET', `${TESTES}/casos/abc`],
    ['PUT', CASO, CORPO_DO_CASO],
    ['PUT', `${CASO}/ativo`, {}],
    ['DELETE', `${TESTES}/casos/abc`],
    ['PUT', PESQUISA, { ativo: true, texto: '' }],
    ['PUT', PESQUISA, { ...PERGUNTA, tenantId: ID }],
  ])('%s %s inválido → 400', async (method, url, payload) => {
    const resposta = await pedir(method, url, payload);

    expect(resposta.statusCode, resposta.body).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    for (const [, , , , service] of ROTAS) {
      expect(service()).not.toHaveBeenCalled();
    }
  });

  // Teto e políticas são validados pelo esquema da chave, dentro do service (real aqui).
  it.each([
    [`${CONFIG}/teto-desconto`, { percentualMaximo: 101 }],
    [`${CONFIG}/teto-desconto`, { percentualMaximo: 10, tenantId: ID }],
    [`${CONFIG}/politicas`, {}],
    [
      `${CONFIG}/politicas`,
      { ...POLITICAS, geografia: { ligada: true, convitePresencial: false, cidades: [] } },
    ],
  ])('PUT %s %j → 400', async (url, payload) => {
    const original = await vi.importActual(
      url.endsWith('politicas')
        ? './bot/politicas/services/politicas.service.js'
        : './ferramentas/services/configuracao.service.js',
    );

    ferramentas.definirTetoDeDesconto.mockImplementation(original.definirTetoDeDesconto);
    politicas.definirPoliticas.mockImplementation(original.definirPoliticas);

    const resposta = await pedir('PUT', url, payload);

    expect(resposta.statusCode, resposta.body).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});
