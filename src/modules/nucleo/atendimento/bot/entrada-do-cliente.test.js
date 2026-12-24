/**
 * @file S1-C02 e S1-C03: mensagens picadas geram uma resposta, figurinha e reação não quebram o
 * fluxo e a intenção vai para a conversa. Fila, banco, IA e envio são dublês.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarFilas } from '../adapters/filas.repository.js';
import { FILA_DO_BOT, INTENCOES_DO_CLIENTE, MOTIVOS_PARA_IGNORAR } from './constants.js';
import { montarMensagensParaIA, textoDoHistorico } from './decisao.js';
import { lerIntencao } from './entrada-do-cliente.js';
import { responderMensagem } from './services/orquestrador.service.js';
import { pedirRespostaDoBot } from './services/pedido.service.js';

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  lerSituacaoDaRodada: vi.fn(),
  lerHistorico: vi.fn(),
  tomarRodada: vi.fn(),
  registrarDecisao: vi.fn(),
  gravarIntencaoDaConversa: vi.fn(),
  enviarMensagem: vi.fn(),
  gerarRespostaIA: vi.fn(),
}));

vi.mock('../configuracao/adapters/espera.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  lerEsperaParaAgrupar: vi.fn(async () => null),
}));

vi.mock('../conhecimento/busca-hibrida/adapters/busca-hibrida.repository.js', () => ({
  temTrechosAtivos: vi.fn(async () => false),
  buscarCandidatos: vi.fn(async () => ({ porVetor: [], porTexto: [] })),
}));

vi.mock('../ferramentas/adapters/ferramentas.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  lerAutonomiasDoTenant: vi.fn(async () => new Map()),
}));

// Rotinas (S2-A02): nenhuma ativa, a rodada fica como antes (e o teste não toca o banco).
vi.mock('#modules/nucleo/atendimento/rotinas/adapters/rotinas.repository.js', () => ({
  listarRotinasAtivas: async () => [],
  lerUsoRecente: async () => [],
  registrarUsoDaRotina: async () => 0,
}));

vi.mock('#core/queue/connection.js', () => ({ criarConexaoRedis: () => ({}) }));

vi.mock('bullmq', () => ({
  Queue: class {
    on() {}

    add(...args) {
      return mocks.add(...args);
    }

    async close() {}
  },
}));

vi.mock('./adapters/rodadas.repository.js', () => ({
  lerSituacaoDaRodada: mocks.lerSituacaoDaRodada,
  lerHistorico: mocks.lerHistorico,
  tomarRodada: mocks.tomarRodada,
  registrarDecisao: mocks.registrarDecisao,
  liberarRodada: vi.fn(),
  concluirEnvioDaRodada: vi.fn(),
  falharEnvioDaRodada: vi.fn(),
}));

vi.mock('./adapters/intencao.repository.js', () => ({
  gravarIntencaoDaConversa: mocks.gravarIntencaoDaConversa,
}));

vi.mock('./services/ganchos-do-bloco-d.service.js', () => ({
  pedirTransbordo: vi.fn(async () => {}),
  guardarRascunho: vi.fn(async () => {}),
  obsoletarRascunhos: vi.fn(async () => {}),
  transbordoAntesDaIA: vi.fn(async () => null),
}));

vi.mock('./services/anti-loop.service.js', () => ({
  botPausadoNaConversa: async () => false,
  conferirLoop: async () => null,
}));

vi.mock('../configuracao/services/bot.service.js', () => ({ botEstaLigado: async () => true }));

vi.mock('../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: async () => ({
    versao: 'v1',
    empresa: { nome: 'Loja Fictícia' },
    persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false },
    instrucoes: '',
    faq: [],
    dadosFixos: [],
    horario: null,
  }),
  haHumanoNoHorario: () => ({ disponivel: true, proximaAbertura: null }),
}));

vi.mock('../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('../services/ia.service.js', () => ({ gerarRespostaIA: mocks.gerarRespostaIA }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: async () => true }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: () => null }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: async () => null }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const AGORA = new Date('2026-12-07T12:00:00Z');
const DEPOIS = new Date('2026-12-08T10:00:00Z');
const PICADAS = ['oi', 'qto custa', 'o corte de cabelo?'];
const IDS = PICADAS.map((_texto, i) => `00000000-0000-4000-8000-0000000000a${i + 1}`);

const respostaDaIA = (objeto) => ({
  semIA: false,
  texto: JSON.stringify({
    decisao: 'responder',
    resposta: 'Vou te passar o valor do corte.',
    ...objeto,
  }),
  modelo: 'gpt-4o-mini',
  custoCentavos: 0,
});

/** @param {{ texto: string | null, tipo?: string, haEntradaMaisNova?: boolean }} dados */
const situacao = ({ texto, tipo = 'texto', haEntradaMaisNova = false }) => ({
  mensagem: { id: IDS[0], conversaId: CONVERSA, direcao: 'entrada', tipo, texto },
  conversa: {
    id: CONVERSA,
    canalId: CONVERSA,
    status: 'aberta',
    modoIa: 'autopilot',
    leadId: null,
    janelaExpiraEm: DEPOIS,
  },
  ultimaSaidaManual: false,
  ultimaDecisao: null,
  haEntradaMaisNova,
});

const responder = (mensagemId = IDS[0]) =>
  responderMensagem({ tenantId: TENANT, mensagemId }, { agora: AGORA });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.add.mockResolvedValue({});
  mocks.lerSituacaoDaRodada.mockResolvedValue(situacao({ texto: 'qto custa?' }));
  mocks.lerHistorico.mockResolvedValue([{ direcao: 'entrada', tipo: 'texto', texto: 'Oi' }]);
  mocks.tomarRodada.mockResolvedValue({ id: RODADA, tentativas: 1 });
  mocks.registrarDecisao.mockResolvedValue(true);
  mocks.gravarIntencaoDaConversa.mockResolvedValue(true);
  mocks.enviarMensagem.mockResolvedValue({ mensagemId: RODADA });
  mocks.gerarRespostaIA.mockResolvedValue(respostaDaIA({ intencao: 'orcamento' }));
});

afterEach(async () => {
  await encerrarFilas();
});

describe('S1-C02: mensagens picadas', () => {
  it('três mensagens seguidas: jobs atrasados e UMA resposta, com o histórico todo', async () => {
    const recebidas = [];

    mocks.lerSituacaoDaRodada.mockImplementation(async (_tenant, id) => {
      const posicao = IDS.indexOf(id);

      return situacao({
        texto: recebidas[posicao],
        haEntradaMaisNova: posicao < recebidas.length - 1,
      });
    });

    mocks.lerHistorico.mockImplementation(async () =>
      recebidas.map((texto) => ({ direcao: 'entrada', tipo: 'texto', texto })),
    );

    for (const [i, texto] of PICADAS.entries()) {
      recebidas.push(texto);
      await pedirRespostaDoBot({ tenantId: TENANT, mensagemId: IDS[i] });
    }

    const jobs = mocks.add.mock.calls;

    expect(jobs).toHaveLength(PICADAS.length);

    for (const [, , opcoes] of jobs) {
      expect(opcoes.delay).toBe(FILA_DO_BOT.ESPERA_PARA_AGRUPAR_MS);
    }

    const resultados = [];

    for (const [, dados] of jobs) {
      resultados.push(await responderMensagem(dados, { agora: AGORA }));
    }

    expect(resultados.map((r) => r.motivo)).toEqual([
      MOTIVOS_PARA_IGNORAR.MENSAGEM_SUPERADA,
      MOTIVOS_PARA_IGNORAR.MENSAGEM_SUPERADA,
      'decisao_do_modelo',
    ]);

    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(1);
    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);

    const { mensagens } = mocks.gerarRespostaIA.mock.calls[0][0];

    // Cada fala do cliente vai delimitada pelo C11.
    expect(mensagens.slice(1).map((m) => m.content)).toEqual(
      PICADAS.map((texto) => `<mensagem_do_cliente>\n${texto}\n</mensagem_do_cliente>`),
    );
  });
});

describe('S1-C03: figurinha e reação', () => {
  it.each(['figurinha', 'reação'])(
    '%s sozinha (tipo `outro`, sem texto): não abre rodada nem responde',
    async () => {
      mocks.lerSituacaoDaRodada.mockResolvedValue(situacao({ texto: null, tipo: 'outro' }));

      await expect(responder()).resolves.toEqual({
        resultado: 'ignorada',
        motivo: MOTIVOS_PARA_IGNORAR.SEM_TEXTO,
      });

      expect(mocks.tomarRodada).not.toHaveBeenCalled();
      expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
      expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    },
  );

  it('figurinha no histórico vira "[figurinha]", não "mensagem não suportada"', () => {
    expect(textoDoHistorico({ direcao: 'entrada', tipo: 'figurinha', texto: null })).toBe(
      '[figurinha]',
    );
  });
});

describe('S1-C03: intenção e português informal', () => {
  it('grava na conversa a intenção que o modelo devolveu', async () => {
    await responder();

    expect(mocks.gravarIntencaoDaConversa).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      intencao: INTENCOES_DO_CLIENTE.ORCAMENTO,
    });
  });

  it('valor fora da lista vira `outro` e a resposta sai normalmente', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(respostaDaIA({ intencao: 'quer fofocar' }));

    await expect(responder()).resolves.toMatchObject({ decisao: 'responder' });

    expect(mocks.gravarIntencaoDaConversa).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      intencao: INTENCOES_DO_CLIENTE.OUTRO,
    });
  });

  it('resposta inválida: não mexe na intenção anterior', async () => {
    mocks.gerarRespostaIA.mockResolvedValue({ semIA: false, texto: 'oi', modelo: 'x' });

    await responder();

    expect(mocks.gravarIntencaoDaConversa).not.toHaveBeenCalled();
  });

  it('erro ao gravar a intenção não impede o envio', async () => {
    mocks.gravarIntencaoDaConversa.mockRejectedValue(new Error('banco'));

    await expect(responder()).resolves.toMatchObject({ resultado: 'concluida' });

    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
  });

  it('modo teste (simulador) não grava a intenção', async () => {
    await responderMensagem(
      { tenantId: TENANT },
      { agora: AGORA, teste: { historico: [{ direcao: 'entrada', texto: 'oi' }] } },
    );

    expect(mocks.gravarIntencaoDaConversa).not.toHaveBeenCalled();
  });

  it.each([
    ['sem o campo', '{"decisao":"responder"}', 'outro'],
    ['não texto', '{"intencao":3}', 'outro'],
    ['maiúsculas', '{"intencao":" Agendamento "}', 'agendamento'],
    ['com cerca de código', '```json\n{"intencao":"reclamacao"}\n```', 'reclamacao'],
    ['ilegível', 'oi', 'outro'],
  ])('lerIntencao %s', (_caso, texto, esperada) => {
    expect(lerIntencao(texto)).toBe(esperada);
  });

  it('o prompt pede a intenção da lista fechada e orienta o português informal', () => {
    const [{ content }] = montarMensagensParaIA({
      contexto: {
        empresa: {},
        persona: { nomeAssistente: 'Ana', tom: 'neutro' },
        faq: [],
        dadosFixos: [],
      },
      humano: { disponivel: true, proximaAbertura: null },
      pessoa: null,
      catalogo: [],
      historico: [],
    });

    expect(content).toContain('português informal');

    for (const valor of Object.values(INTENCOES_DO_CLIENTE)) {
      expect(content).toContain(`"${valor}"`);
    }
  });
});
