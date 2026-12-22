/**
 * @file Testes de rota do simulador (S1-G06): papel, flag, validação, limite de taxa e a prova
 * de que o teste não vai à Meta nem grava no CRM. O orquestrador é o real.
 */
import Fastify from 'fastify';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarContadores } from '#core/cache/contador-janela.js';
import { AppError } from '#core/errors/app-error.js';
import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { registrarBot } from '../registro.js';
import {
  LIMITES_DO_SIMULADOR,
  TAXAS_DO_SIMULADOR,
  URL_DO_SIMULADOR,
} from '../simulador/constants.js';

const mocks = vi.hoisted(() => ({
  flagLigada: { valor: true },
  // Banco, envio, filas, CRM e Bloco D: nada disto pode ser chamado.
  getTenantClient: vi.fn(),
  getAdminClient: vi.fn(),
  enviarMensagem: vi.fn(),
  obterApiPublica: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  pedirTransbordo: vi.fn(),
  guardarRascunho: vi.fn(),
  obsoletarRascunhos: vi.fn(),
  rodadas: {
    lerSituacaoDaRodada: vi.fn(),
    lerHistorico: vi.fn(),
    tomarRodada: vi.fn(),
    liberarRodada: vi.fn(),
    registrarDecisao: vi.fn(),
    concluirEnvioDaRodada: vi.fn(),
    falharEnvioDaRodada: vi.fn(),
  },
  // O que o teste usa de verdade (aqui dublado): base do negócio e IA.
  obterContextoDoNegocio: vi.fn(),
  gerarRespostaIA: vi.fn(),
  podeUsarIA: vi.fn(),
}));

// Ferramentas (S2-A01): sem ferramenta liberada, o executor não toca o banco nem muda a rodada
// (o teste é do simulador/orquestrador, não do motor de ferramentas).
vi.mock('#modules/nucleo/atendimento/ferramentas/services/executor.service.js', () => ({
  ferramentasParaOModelo: async () => [],
  processarPedidosDaRodada: async () => [],
}));

// Rotinas (S2-A02): nenhuma ativa, a rodada fica como antes (e o teste não toca o banco).
// S3-A07: os níveis das ações e dos assuntos, sem tocar o banco (nenhuma escolha: como antes).
vi.mock(
  '#modules/nucleo/atendimento/ferramentas/adapters/ferramentas.repository.js',
  async (importOriginal) => ({
    ...(await importOriginal()),
    lerAutonomiasDoTenant: async () => new Map(),
  }),
);

vi.mock('#modules/nucleo/atendimento/rotinas/adapters/rotinas.repository.js', () => ({
  listarRotinasAtivas: async () => [],
  lerUsoRecente: async () => [],
  registrarUsoDaRotina: async () => 0,
}));

vi.mock('#core/db/tenantClient.js', () => ({
  getTenantClient: mocks.getTenantClient,
  getAdminClient: mocks.getAdminClient,
}));

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: vi.fn(async () => mocks.flagLigada.valor),
  exigirFeature: vi.fn(() => async () => {
    if (!mocks.flagLigada.valor) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FEATURE_NOT_ENABLED,
        message: 'Recurso desligado',
      });
    }
  }),
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));
vi.mock('../adapters/rodadas.repository.js', () => mocks.rodadas);

vi.mock('../services/ganchos-do-bloco-d.service.js', () => ({
  pedirTransbordo: mocks.pedirTransbordo,
  guardarRascunho: mocks.guardarRascunho,
  obsoletarRascunhos: mocks.obsoletarRascunhos,
  // Gatilhos do S1-D04 só leem a configuração do dono; aqui, sem gatilho.
  transbordoAntesDaIA: vi.fn(async () => null),
}));

vi.mock('../../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('../../configuracao/services/bot.service.js', () => ({ botEstaLigado: vi.fn() }));

vi.mock('../../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: () => ({ disponivel: true, proximaAbertura: null }),
}));

vi.mock('../../services/ia.service.js', () => ({ gerarRespostaIA: mocks.gerarRespostaIA }));
vi.mock('../../services/uso-ia.service.js', () => ({ podeUsarIA: mocks.podeUsarIA }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const OUTRO_TENANT = '00000000-0000-4000-8000-000000000002';
const POR_MINUTO = TAXAS_DO_SIMULADOR[0].maximo;
const PRECO = 5_000;
const CORPO = { historico: [{ direcao: 'entrada', texto: 'Qual o horário?' }] };

const CONTEXTO = {
  versao: 'v1',
  empresa: { nome: 'Loja Fictícia' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
  horario: null,
};

/** @param {object} decisao */
const ia = (decisao) => ({
  semIA: false,
  texto: JSON.stringify(decisao),
  modelo: 'gpt-4o-mini',
  custoCentavos: 1,
});

let app;

/**
 * @param {unknown} [payload]
 * @param {Record<string, string>} [headers]
 */
const simular = (payload = CORPO, headers = {}) =>
  app.inject({ method: 'POST', url: URL_DO_SIMULADOR, payload, headers });

const nadaSaiu = () => {
  for (const fn of [
    mocks.getTenantClient,
    mocks.getAdminClient,
    mocks.enviarMensagem,
    mocks.obterApiPublica,
    mocks.buscarUsuarioBot,
    mocks.pedirTransbordo,
    mocks.guardarRascunho,
    mocks.obsoletarRascunhos,
    ...Object.values(mocks.rodadas),
  ]) {
    expect(fn).not.toHaveBeenCalled();
  }
};

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv('REDIS_URL', '');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await encerrarContadores();
  mocks.flagLigada.valor = true;
  mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
  mocks.gerarRespostaIA.mockResolvedValue(ia({ decisao: 'responder', resposta: 'Das 9h às 18h.' }));
  mocks.podeUsarIA.mockResolvedValue({ permitido: false, motivo: 'teto_mensal' });

  await app?.close();
  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = {
      tenantId: req.headers['x-tenant'] ?? TENANT,
      userId: 'u1',
      role: req.headers['x-papel'] ?? 'DONO',
    };
  });

  registerErrorHandlers(app);
  registrarBot(app);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await encerrarContadores();
  vi.unstubAllEnvs();
});

describe('acesso', () => {
  it('DONO e MASTER simulam', async () => {
    for (const papel of ['DONO', 'MASTER']) {
      const resposta = await simular(CORPO, { 'x-papel': papel });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    }
  });

  it('OPERADOR → 403, sem gastar IA', async () => {
    const resposta = await simular(CORPO, { 'x-papel': 'OPERADOR' });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  });

  it('flag `atendimento.ia` desligada → 403, sem gastar IA', async () => {
    mocks.flagLigada.valor = false;

    const resposta = await simular();

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  });
});

describe('resultado: nada vai à Meta nem é gravado no CRM', () => {
  it('autopilot: devolve decisão, texto e envio simulado', async () => {
    const resposta = await simular({
      ...CORPO,
      pessoa: { campos: { nome: 'Maria Teste' } },
      catalogo: [{ nome: 'Corte Fictício', preco: { centavos: PRECO } }],
    });

    // Primeira resposta: o aviso de assistente virtual (S1-C07) vem antes; `vendas` (S1-C04)
    // traz o que a extração faria (nada, sem campos marcados).
    const texto = 'Sou Ana, assistente virtual da Loja Fictícia.\nDas 9h às 18h.';

    expect(resposta.json().data).toEqual({
      resultado: 'concluida',
      decisao: 'responder',
      motivo: 'decisao_do_modelo',
      entrega: 'envio',
      resposta: texto,
      envioSimulado: { tipo: 'texto', texto },
      motivoSemIA: null,
      vendas: null,
      // "Por que respondeu isso" (S2-AJ06): o item do catálogo do teste aparece como fonte.
      fonte: expect.objectContaining({ catalogo: [{ id: null, titulo: 'Corte Fictício' }] }),
    });

    const { tenantId, conversaId, mensagens } = mocks.gerarRespostaIA.mock.calls[0][0];

    expect({ tenantId, conversaId }).toEqual({ tenantId: TENANT, conversaId: null });
    expect(mensagens[0].content).toContain('Maria Teste');
    expect(mensagens[0].content).toContain('Corte Fictício (R$ 50,00)');
    nadaSaiu();
  });

  it('shadow: rascunho, sem envio simulado', async () => {
    const resposta = await simular({ ...CORPO, modoIa: 'shadow' });

    expect(resposta.json().data).toMatchObject({ entrega: 'rascunho', envioSimulado: null });
    nadaSaiu();
  });

  it('transbordo: não chama o Bloco D', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(ia({ decisao: 'transbordar' }));

    const resposta = await simular();

    expect(resposta.json().data).toMatchObject({
      decisao: 'transbordar',
      entrega: 'nenhuma',
      resposta: null,
      envioSimulado: null,
    });

    nadaSaiu();
  });

  it('IA barrada: transbordo `sem_ia` com o motivo do bloqueio, sem avisar o teto', async () => {
    mocks.gerarRespostaIA.mockResolvedValue({ semIA: true, motivo: 'teto_mensal' });

    const resposta = await simular();

    expect(resposta.json().data).toMatchObject({ motivo: 'sem_ia', motivoSemIA: 'teto_mensal' });
    expect(mocks.podeUsarIA).toHaveBeenCalledWith(TENANT, { avisar: false });
    nadaSaiu();
  });

  it('falha transitória da IA: responde `ia_falhou`, sem 500', async () => {
    mocks.gerarRespostaIA.mockRejectedValue(
      Object.assign(new Error('x'), { codigo: 'http_503', transitorio: true }),
    );

    const resposta = await simular();

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toMatchObject({ decisao: 'transbordar', motivo: 'ia_falhou' });
    nadaSaiu();
  });
});

describe('validação', () => {
  const cliente = { direcao: 'entrada', texto: 'Oi' };
  const longoDoCliente = 'x'.repeat(LIMITES_DO_SIMULADOR.TEXTO_DO_CLIENTE + 1);

  it.each([
    ['sem histórico', {}],
    ['histórico vazio', { historico: [] }],
    ['mensagens demais', { historico: Array(LIMITES_DO_SIMULADOR.MENSAGENS + 1).fill(cliente) }],
    ['texto vazio', { historico: [{ direcao: 'entrada', texto: '   ' }] }],
    ['texto do cliente longo', { historico: [{ direcao: 'entrada', texto: longoDoCliente }] }],
    ['última da empresa', { historico: [cliente, { direcao: 'saida', texto: 'Olá' }] }],
    ['direção desconhecida', { historico: [{ direcao: 'x', texto: 'Oi' }] }],
    ['modo desativado', { historico: [cliente], modoIa: 'desativado' }],
    ['campo desconhecido', { historico: [cliente], tenantId: OUTRO_TENANT }],
    [
      'catálogo grande demais',
      {
        historico: [cliente],
        catalogo: Array(LIMITES_DO_SIMULADOR.ITENS_DO_CATALOGO + 1).fill({ nome: 'a' }),
      },
    ],
    [
      'campos demais na pessoa',
      {
        historico: [cliente],
        pessoa: {
          campos: Object.fromEntries(
            Array.from({ length: LIMITES_DO_SIMULADOR.CAMPOS_DA_PESSOA + 1 }, (_, i) => [i, 'a']),
          ),
        },
      },
    ],
  ])('%s → 400, sem gastar IA', async (_caso, payload) => {
    const resposta = await simular(payload);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  });

  it('a resposta mais longa do bot cabe de volta no histórico', async () => {
    const texto = 'x'.repeat(LIMITES_DO_SIMULADOR.TEXTO_DA_EMPRESA);
    const resposta = await simular({ historico: [{ direcao: 'saida', texto }, cliente] });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  });
});

describe('limite de taxa por empresa', () => {
  it('passou do teto por minuto → 429 com Retry-After; outra empresa segue', async () => {
    for (let i = 0; i < POR_MINUTO; i += 1) {
      expect((await simular()).statusCode).toBe(HTTP_STATUS.OK);
    }

    const barrada = await simular();

    expect(barrada.statusCode).toBe(HTTP_STATUS.TOO_MANY_REQUESTS);
    expect(barrada.json().error.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(Number(barrada.headers['retry-after'])).toBeGreaterThan(0);
    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(POR_MINUTO);

    const outra = await simular(CORPO, { 'x-tenant': OUTRO_TENANT });

    expect(outra.statusCode).toBe(HTTP_STATUS.OK);
  });
});

describe('por que o bot respondeu isso (S2-AJ06)', () => {
  it('devolve o resumo de fontes sem a auditoria crua e sem gravar nada', async () => {
    mocks.obterContextoDoNegocio.mockResolvedValue({
      ...CONTEXTO,
      instrucoes: 'Seja breve.',
      faq: [{ id: 'f1', pergunta: 'Horário?', resposta: 'Das 9h às 18h.' }],
    });

    const resposta = await simular();
    const dados = resposta.json().data;

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(dados.fonte.regrasDoDono).toEqual({ instrucoes: true });
    expect(dados.fonte.faq).toEqual([{ id: 'f1', titulo: 'Horário?' }]);
    expect(dados.fonte.documentos).toEqual([]);
    expect(dados.fonte.precedencia).toBeNull();
    expect(dados.fonte.travaComercial).toBeNull();
    expect(dados).not.toHaveProperty('fontes');
    expect(dados).not.toHaveProperty('rodadaId');
    nadaSaiu();
  });
});
