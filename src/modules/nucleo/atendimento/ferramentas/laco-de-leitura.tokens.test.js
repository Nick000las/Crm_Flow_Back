import { beforeEach, describe, expect, it, vi } from 'vitest';

import { responderMensagem } from '../bot/services/orquestrador.service.js';
import { estimarTokens } from '../rotinas/prompt.js';
import { blocoDaAgendaDoCliente } from './agenda/prompt-da-agenda.js';
import { obterFerramenta } from './catalogo.js';

/**
 * S2-B05: medição dos tokens de entrada e das chamadas por rodada no C6 (`registrarUsoIA` de
 * verdade pelo `gerarRespostaIA`), com o provedor falso (1 token a cada 4 caracteres do pedido),
 * para o laço de leitura e o bloco "Agendamentos do cliente". Cenários: sem ferramenta; com as
 * ferramentas de agenda oferecidas e sem pedir consulta; com o laço (consulta com 6 horários, o
 * máximo); e a agenda do cliente com 5 agendamentos (o máximo do bloco). `MEDIR_TOKENS=1` imprime.
 */

const mocks = vi.hoisted(() => ({
  lerSituacaoDaRodada: vi.fn(),
  lerHistorico: vi.fn(),
  tomarRodada: vi.fn(),
  liberarRodada: vi.fn(),
  registrarDecisao: vi.fn(),
  concluirEnvioDaRodada: vi.fn(),
  falharEnvioDaRodada: vi.fn(),
  botEstaLigado: vi.fn(),
  obterContextoDoNegocio: vi.fn(),
  haHumanoNoHorario: vi.fn(),
  enviarMensagem: vi.fn(),
  featureAtiva: vi.fn(),
  obterApiPublica: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  pedirTransbordo: vi.fn(),
  guardarRascunho: vi.fn(),
  obsoletarRascunhos: vi.fn(),
  transbordoAntesDaIA: vi.fn(),
  botPausadoNaConversa: vi.fn(),
  conferirLoop: vi.fn(),
  avisarClienteSemIA: vi.fn(),
  ferramentasParaOModelo: vi.fn(),
  processarPedidosDaRodada: vi.fn(),
  leiturasDoLaco: vi.fn(),
  executarLeitura: vi.fn(),
  lerAgendaDoCliente: vi.fn(),
  // C6 de verdade (`gerarRespostaIA`), com o provedor e o registro de uso falsos.
  chamarIA: vi.fn(),
  podeUsarIA: vi.fn(),
  registrarUsoIA: vi.fn(),
}));

vi.mock('../conhecimento/busca-hibrida/adapters/busca-hibrida.repository.js', () => ({
  temTrechosAtivos: vi.fn(async () => false),
  buscarCandidatos: vi.fn(async () => ({ porVetor: [], porTexto: [] })),
}));

vi.mock('./adapters/ferramentas.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  lerAutonomiasDoTenant: vi.fn(async () => new Map()),
}));

// Rotinas (S2-A02): nenhuma ativa.
vi.mock('../rotinas/adapters/rotinas.repository.js', () => ({
  listarRotinasAtivas: async () => [],
  lerUsoRecente: async () => [],
  lerUltimoUsoDasRotinas: async () => [],
  registrarUsoDaRotina: async () => 0,
}));

vi.mock('./services/laco-de-leitura.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  leiturasDoLaco: mocks.leiturasDoLaco,
  executarLeitura: mocks.executarLeitura,
}));

vi.mock('./services/agenda-do-cliente.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  lerAgendaDoCliente: mocks.lerAgendaDoCliente,
}));

vi.mock('../adapters/ia-openai-compat.provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chamarIA: mocks.chamarIA,
}));

// A configuração da IA do provedor falso (o resto do ambiente não importa aqui).
vi.mock('#core/config/env.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadEnv: () => ({
    IA_BASE_URL: 'https://ia.falsa.test/v1',
    IA_API_KEY: 'chave-falsa',
    IA_MODELO: 'gpt-4o-mini',
  }),
}));

vi.mock('../services/uso-ia.service.js', () => ({
  podeUsarIA: mocks.podeUsarIA,
  registrarUsoIA: mocks.registrarUsoIA,
}));

vi.mock('./services/executor.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  ferramentasParaOModelo: mocks.ferramentasParaOModelo,
  processarPedidosDaRodada: mocks.processarPedidosDaRodada,
}));

vi.mock('../bot/adapters/rodadas.repository.js', () => ({
  lerSituacaoDaRodada: mocks.lerSituacaoDaRodada,
  lerHistorico: mocks.lerHistorico,
  tomarRodada: mocks.tomarRodada,
  liberarRodada: mocks.liberarRodada,
  registrarDecisao: mocks.registrarDecisao,
  concluirEnvioDaRodada: mocks.concluirEnvioDaRodada,
  falharEnvioDaRodada: mocks.falharEnvioDaRodada,
}));

vi.mock('../bot/adapters/intencao.repository.js', () => ({ gravarIntencaoDaConversa: vi.fn() }));
vi.mock('../configuracao/services/bot.service.js', () => ({ botEstaLigado: mocks.botEstaLigado }));

vi.mock('../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: mocks.haHumanoNoHorario,
  PERSONA_PADRAO: { avisoAssistenteVirtual: 'Sou o assistente virtual da empresa.' },
}));

vi.mock('../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));

vi.mock('#core/registry/modules.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterApiPublica: mocks.obterApiPublica,
}));

// Modo observação (S2-A08) desligado: a rodada segue o caminho normal.
vi.mock('./services/configuracao.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  modoObservacaoLigado: async () => false,
}));

vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('../bot/services/ganchos-do-bloco-d.service.js', () => ({
  pedirTransbordo: mocks.pedirTransbordo,
  guardarRascunho: mocks.guardarRascunho,
  obsoletarRascunhos: mocks.obsoletarRascunhos,
  transbordoAntesDaIA: mocks.transbordoAntesDaIA,
}));

vi.mock('../bot/services/anti-loop.service.js', () => ({
  botPausadoNaConversa: mocks.botPausadoNaConversa,
  conferirLoop: mocks.conferirLoop,
}));

vi.mock('../bot/services/plano-b.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarClienteSemIA: mocks.avisarClienteSemIA,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const JOB = { tenantId: TENANT, mensagemId: MENSAGEM };
const AGORA = new Date('2026-12-06T12:00:00Z');
const HORARIOS_NA_CONSULTA = 6;
const AGENDAMENTOS_NO_BLOCO = 5;
const SEMANA_MS = 604_800_000;
const PRIMEIRO_AGENDAMENTO = new Date('2026-12-10T18:00:00Z');
const DATA = 'AAAA-MM-DD'.length;
const DUAS = 2;

/**
 * Metas (tokens de entrada por rodada; 4 caracteres por token).
 * - rodada sem pedido de leitura: UMA chamada; a linha do laço custa no máximo `META_LINHA`;
 * - rodada com o laço: DUAS chamadas; a 2ª custa a 1ª + no máximo `META_RESULTADO` (o pedido do
 *   modelo e o bloco do resultado, cortado em 2.000 caracteres por leitura);
 * - o bloco "Agendamentos do cliente" com 5 agendamentos: no máximo `META_AGENDA`.
 *
 * Medido (MEDIR_TOKENS=1): sem ferramenta 1.313 (1 chamada); as 5 da agenda oferecidas 2.119; com
 * a linha do laço 2.168 (+49); com o laço 2.168 + 2.650 = 4.818 (2 chamadas, a 2ª +482); com a
 * agenda do cliente (5 itens) 2.378 (+210).
 */
const META_LINHA = 60;
const META_RESULTADO = 600;
const META_AGENDA = 400;

const CONTEXTO = {
  versao: 'v1',
  geradoEm: AGORA.toISOString(),
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [{ id: 'f1', pergunta: 'Horário?', resposta: 'Das 9h às 18h.' }],
  dadosFixos: [],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

const DA_AGENDA = [
  'consultar_disponibilidade',
  'agendar_horario',
  'confirmar_agendamento',
  'remarcar_agendamento',
  'cancelar_agendamento',
].map((nome) => obterFerramenta(nome));

const PEDE_CONSULTA = JSON.stringify({
  decisao: 'responder',
  resposta: 'Vou ver a agenda.',
  ferramentas: [{ nome: 'consultar_disponibilidade', entrada: { servico: 'Consulta' } }],
});
const OFERECE = JSON.stringify({
  decisao: 'perguntar',
  resposta: 'Tenho qua, 16/12 às 15:00; qui, 17/12 às 10:00 ou sex, 18/12 às 14:00. Qual prefere?',
});

/** A saída da consulta no pior caso (6 horários, o máximo da ferramenta). */
const SAIDA_DA_CONSULTA = (() => {
  const opcoes = Array.from({ length: HORARIOS_NA_CONSULTA }, (_, i) => ({
    inicio: `2026-12-1${i}T18:00:00.000Z`,
    data: `2026-12-1${i}`,
    hora: '15:00',
    profissional: 'Dra. Ana Beatriz',
    rotulo: `qua, 1${i}/12 às 15:00 com Dra. Ana Beatriz`,
  }));

  return {
    servico: 'Consulta de avaliação',
    profissional: null,
    fuso: 'America/Sao_Paulo',
    opcoes,
    mensagem: `Horários livres: ${opcoes.map((opcao) => opcao.rotulo).join('; ')}.`,
  };
})();

/** O bloco da agenda do cliente no pior caso (5 agendamentos, o máximo do bloco). */
const AGENDA_MAXIMA = blocoDaAgendaDoCliente({
  fuso: 'America/Sao_Paulo',
  itens: Array.from({ length: AGENDAMENTOS_NO_BLOCO }, (_, i) => ({
    id: `r${i}`,
    servicoNome: 'Consulta de avaliação',
    recursoNome: 'Dra. Ana Beatriz',
    inicio: new Date(PRIMEIRO_AGENDAMENTO.getTime() + i * SEMANA_MS).toISOString(),
    data: new Date(PRIMEIRO_AGENDAMENTO.getTime() + i * SEMANA_MS).toISOString().slice(0, DATA),
    hora: '15:00',
    estado: i === 0 ? 'pendente_confirmacao' : 'confirmada',
    expiraEm: i === 0 ? '2026-12-06T13:00:00.000Z' : null,
  })),
  doBotNestaConversa: new Set(['r0']),
});

const tokensPorChamada = () => mocks.registrarUsoIA.mock.calls.map(([uso]) => uso.tokensEntrada);

/**
 * Roda uma rodada com as ferramentas, as leituras do laço e as respostas dadas (uma por chamada).
 *
 * @param {{ ferramentas?: object[], noLaco?: string[], respostas: string[], agenda?: string|null }} cenario
 */
async function medir({ ferramentas = [], noLaco = [], respostas, agenda = null }) {
  vi.clearAllMocks();
  mocks.ferramentasParaOModelo.mockResolvedValue(ferramentas);
  mocks.leiturasDoLaco.mockResolvedValue(noLaco);
  mocks.lerAgendaDoCliente.mockResolvedValue(agenda);

  for (const resposta of respostas) {
    mocks.chamarIA.mockImplementationOnce(async ({ mensagens }) => ({
      texto: resposta,
      tokensEntrada: estimarTokens(mensagens.map((mensagem) => mensagem.content).join('\n')),
      tokensSaida: estimarTokens(resposta),
      tokensCache: 0,
      usageAusente: false,
    }));
  }

  await responderMensagem(JOB, { agora: AGORA });

  const porChamada = tokensPorChamada();

  return {
    chamadas: mocks.chamarIA.mock.calls.length,
    porChamada,
    total: porChamada.reduce((soma, valor) => soma + valor, 0),
  };
}

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  mocks.lerSituacaoDaRodada.mockResolvedValue({
    mensagem: {
      id: MENSAGEM,
      conversaId: CONVERSA,
      direcao: 'entrada',
      tipo: 'texto',
      texto: 'Quero marcar uma consulta',
    },
    conversa: {
      id: CONVERSA,
      canalId: CONVERSA,
      status: 'aberta',
      modoIa: 'shadow',
      leadId: PESSOA,
      janelaExpiraEm: new Date('2026-12-07T10:00:00Z'),
    },
    ultimaSaidaManual: false,
    ultimaDecisao: 'responder',
    haEntradaMaisNova: false,
  });

  mocks.lerHistorico.mockResolvedValue([
    { direcao: 'entrada', tipo: 'texto', texto: 'Quero marcar uma consulta' },
  ]);

  mocks.tomarRodada.mockResolvedValue({ id: MENSAGEM, tentativas: 1 });
  mocks.registrarDecisao.mockResolvedValue(true);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
  mocks.haHumanoNoHorario.mockReturnValue({ disponivel: true, proximaAbertura: null });
  mocks.featureAtiva.mockResolvedValue(true);

  mocks.obterApiPublica.mockReturnValue({
    lerContextoPessoa: async () => null,
    listarCatalogo: async () => ({ itens: [], truncado: false }),
  });

  mocks.transbordoAntesDaIA.mockResolvedValue(null);
  mocks.botPausadoNaConversa.mockResolvedValue(false);
  mocks.conferirLoop.mockResolvedValue(null);
  mocks.processarPedidosDaRodada.mockResolvedValue([]);
  mocks.podeUsarIA.mockResolvedValue({ permitido: true });
  mocks.registrarUsoIA.mockResolvedValue(undefined);

  mocks.executarLeitura.mockResolvedValue({
    nome: 'consultar_disponibilidade',
    situacao: 'executada',
    saida: SAIDA_DA_CONSULTA,
  });
});

describe('S2-B05: tokens e chamadas por rodada no C6 (provedor falso)', () => {
  it('mede sem ferramenta × com as da agenda × com o laço × com a agenda do cliente', async () => {
    const sem = await medir({ respostas: [OFERECE] });
    const comFerramentas = await medir({ ferramentas: DA_AGENDA, respostas: [OFERECE] });
    const comLinha = await medir({
      ferramentas: DA_AGENDA,
      noLaco: ['consultar_disponibilidade'],
      respostas: [OFERECE],
    });
    const comLaco = await medir({
      ferramentas: DA_AGENDA,
      noLaco: ['consultar_disponibilidade'],
      respostas: [PEDE_CONSULTA, OFERECE],
    });
    const comAgenda = await medir({
      ferramentas: DA_AGENDA,
      noLaco: ['consultar_disponibilidade'],
      respostas: [OFERECE],
      agenda: AGENDA_MAXIMA,
    });

    if (process.env.MEDIR_TOKENS === '1') {
      console.table({
        'sem ferramenta': sem,
        'agenda oferecida, sem laço': comFerramentas,
        'agenda + linha do laço, sem pedir': comLinha,
        'laço (consulta com 6 horários)': comLaco,
        'agenda do cliente (5 itens)': comAgenda,
      });
    }

    // Sem ferramenta: uma chamada (nada muda para o tenant sem a agenda ligada).
    expect(sem.chamadas).toBe(1);
    // Rodada sem pedido de leitura: uma chamada; a linha do laço é barata.
    expect(comLinha.chamadas).toBe(1);
    expect(comLinha.total - comFerramentas.total).toBeLessThanOrEqual(META_LINHA);
    // Com o laço: exatamente uma chamada a mais; a 2ª = a 1ª + o pedido + o resultado.
    expect(comLaco.chamadas).toBe(DUAS);
    expect(comLaco.porChamada[0]).toBe(comLinha.total);
    expect(comLaco.porChamada[1] - comLaco.porChamada[0]).toBeLessThanOrEqual(META_RESULTADO);
    // O bloco da agenda do cliente no pior caso.
    expect(comAgenda.chamadas).toBe(1);
    expect(comAgenda.total - comLinha.total).toBeLessThanOrEqual(META_AGENDA);
  });
});
