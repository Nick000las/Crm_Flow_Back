/**
 * T6 (teste obrigatório da Sprint 1, TRA-07, S1-D07): bot calado com humano na conversa. Com uma
 * pessoa na conversa (resposta manual depois da última devolução, ou transbordo pendente) a
 * mensagem do cliente não abre rodada: a IA não é chamada, nada é gravado, enviado ou redigido.
 * Devolvida ao bot, a próxima mensagem volta a ser respondida. Pausado com prazo (modo
 * `desativado`), o bot também fica calado.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MOTIVOS_PARA_IGNORAR } from '../constants.js';
import { motivoParaIgnorar, responderMensagem } from './orquestrador.service.js';

const mocks = vi.hoisted(() => ({
  lerSituacaoDaRodada: vi.fn(),
  lerHistorico: vi.fn(),
  tomarRodada: vi.fn(),
  registrarDecisao: vi.fn(),
  concluirEnvioDaRodada: vi.fn(),
  botEstaLigado: vi.fn(),
  obterContextoDoNegocio: vi.fn(),
  haHumanoNoHorario: vi.fn(),
  enviarMensagem: vi.fn(),
  gerarRespostaIA: vi.fn(),
  featureAtiva: vi.fn(),
  obterApiPublica: vi.fn(),
  pedirTransbordo: vi.fn(),
  guardarRascunho: vi.fn(),
  obsoletarRascunhos: vi.fn(),
  transbordoAntesDaIA: vi.fn(),
  botPausadoNaConversa: vi.fn(),
  conferirLoop: vi.fn(),
  avisarClienteSemIA: vi.fn(),
}));

vi.mock('../../conhecimento/busca-hibrida/adapters/busca-hibrida.repository.js', () => ({
  temTrechosAtivos: vi.fn(async () => false),
  buscarCandidatos: vi.fn(async () => ({ porVetor: [], porTexto: [] })),
}));

vi.mock('../../ferramentas/adapters/ferramentas.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  lerAutonomiasDoTenant: vi.fn(async () => new Map()),
}));

// Rotinas (S2-A02): nenhuma ativa, a rodada fica como antes (e o teste não toca o banco).
vi.mock('#modules/nucleo/atendimento/rotinas/adapters/rotinas.repository.js', () => ({
  listarRotinasAtivas: async () => [],
  lerUsoRecente: async () => [],
  registrarUsoDaRotina: async () => 0,
}));

vi.mock('../adapters/rodadas.repository.js', () => ({
  lerSituacaoDaRodada: mocks.lerSituacaoDaRodada,
  lerHistorico: mocks.lerHistorico,
  tomarRodada: mocks.tomarRodada,
  liberarRodada: vi.fn(),
  registrarDecisao: mocks.registrarDecisao,
  concluirEnvioDaRodada: mocks.concluirEnvioDaRodada,
  falharEnvioDaRodada: vi.fn(),
}));

vi.mock('../adapters/intencao.repository.js', () => ({ gravarIntencaoDaConversa: vi.fn() }));

vi.mock('../vendas/services/vendas.service.js', () => ({
  aplicarVendas: vi.fn(async () => null),
  lerCamposDaExtracao: vi.fn(async () => null),
}));

vi.mock('../../configuracao/services/bot.service.js', () => ({
  botEstaLigado: mocks.botEstaLigado,
}));

vi.mock('../../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: mocks.haHumanoNoHorario,
  PERSONA_PADRAO: { avisoAssistenteVirtual: 'Sou o assistente virtual da empresa.' },
}));

vi.mock('../../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('../../services/ia.service.js', () => ({ gerarRespostaIA: mocks.gerarRespostaIA }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: vi.fn(async () => null) }));

vi.mock('./ganchos-do-bloco-d.service.js', () => ({
  pedirTransbordo: mocks.pedirTransbordo,
  guardarRascunho: mocks.guardarRascunho,
  obsoletarRascunhos: mocks.obsoletarRascunhos,
  transbordoAntesDaIA: mocks.transbordoAntesDaIA,
}));

vi.mock('./anti-loop.service.js', () => ({
  botPausadoNaConversa: mocks.botPausadoNaConversa,
  conferirLoop: mocks.conferirLoop,
}));

vi.mock('./plano-b.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarClienteSemIA: mocks.avisarClienteSemIA,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const SAIDA = '00000000-0000-4000-8000-0000000000f1';
const AGORA = new Date('2026-12-08T12:00:00Z');
const DEPOIS = new Date('2026-12-09T10:00:00Z');
const JOB = { tenantId: TENANT, mensagemId: MENSAGEM };

const CONTEXTO = {
  versao: 'v1',
  geradoEm: AGORA.toISOString(),
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

/**
 * A situação que `lerSituacaoDaRodada` devolve; os sinais do humano vêm do SQL (0083).
 *
 * @param {object} [extra]
 * @param {object} [conversa]
 */
const situacao = (extra = {}, conversa = {}) => ({
  mensagem: {
    id: MENSAGEM,
    conversaId: CONVERSA,
    direcao: 'entrada',
    tipo: 'texto',
    texto: 'Ainda estão aí?',
  },
  conversa: {
    id: CONVERSA,
    canalId: CANAL,
    status: 'aberta',
    modoIa: 'autopilot',
    leadId: null,
    janelaExpiraEm: DEPOIS,
    ...conversa,
  },
  ultimaSaidaManual: false,
  ultimaDecisao: 'responder',
  transbordoPendente: false,
  haEntradaMaisNova: false,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  mocks.lerHistorico.mockResolvedValue([
    { direcao: 'saida', tipo: 'texto', texto: 'Olá!' },
    { direcao: 'entrada', tipo: 'texto', texto: 'Ainda estão aí?' },
  ]);

  mocks.tomarRodada.mockResolvedValue({ id: RODADA, tentativas: 1 });
  mocks.registrarDecisao.mockResolvedValue(true);
  mocks.concluirEnvioDaRodada.mockResolvedValue(true);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
  mocks.haHumanoNoHorario.mockReturnValue({ disponivel: true, proximaAbertura: null });
  mocks.enviarMensagem.mockResolvedValue({ mensagemId: SAIDA });
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.obterApiPublica.mockReturnValue({});
  mocks.obsoletarRascunhos.mockResolvedValue(undefined);
  mocks.transbordoAntesDaIA.mockResolvedValue(null);
  mocks.botPausadoNaConversa.mockResolvedValue(false);
  mocks.conferirLoop.mockResolvedValue(null);
  mocks.avisarClienteSemIA.mockResolvedValue({ avisado: false, mensagemId: null });

  mocks.gerarRespostaIA.mockResolvedValue({
    semIA: false,
    texto: JSON.stringify({ decisao: 'responder', resposta: 'Estamos sim!' }),
    modelo: 'gpt-4o-mini',
    tokens: { entrada: 1, saida: 1, cache: 0 },
    custoCentavos: 0,
  });
});

/** Nada do bot aconteceu: sem IA, sem rodada, sem envio, sem rascunho, sem transbordo. */
const esperarBotCalado = () => {
  expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  expect(mocks.tomarRodada).not.toHaveBeenCalled();
  expect(mocks.registrarDecisao).not.toHaveBeenCalled();
  expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  expect(mocks.guardarRascunho).not.toHaveBeenCalled();
  expect(mocks.pedirTransbordo).not.toHaveBeenCalled();
  expect(mocks.avisarClienteSemIA).not.toHaveBeenCalled();
};

describe('T6: bot calado com humano na conversa (TRA-07)', () => {
  it.each([
    ['uma pessoa respondeu depois da última devolução', { ultimaSaidaManual: true }],
    ['a conversa aguarda humano (transbordo pendente)', { transbordoPendente: true }],
    [
      'pessoa respondeu e a conversa aguarda humano',
      { ultimaSaidaManual: true, transbordoPendente: true },
    ],
  ])('%s: a mensagem do cliente não abre rodada', async (_caso, sinais) => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(situacao(sinais));

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual({
      resultado: 'ignorada',
      motivo: MOTIVOS_PARA_IGNORAR.CONVERSA_COM_HUMANO,
    });

    esperarBotCalado();
  });

  it.each(['autopilot', 'shadow'])(
    'vale nos dois modos (%s): nem resposta nem rascunho',
    async (modoIa) => {
      mocks.lerSituacaoDaRodada.mockResolvedValue(
        situacao({ ultimaSaidaManual: true }, { modoIa }),
      );

      await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
        resultado: 'ignorada',
        motivo: MOTIVOS_PARA_IGNORAR.CONVERSA_COM_HUMANO,
      });

      esperarBotCalado();
    },
  );

  it('o humano vence o gatilho de transbordo e o loop: nada é conferido nem gravado', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(situacao({ ultimaSaidaManual: true }));

    mocks.transbordoAntesDaIA.mockResolvedValue({
      decisao: 'transbordar',
      motivo: 'palavra_de_risco',
    });

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.transbordoAntesDaIA).not.toHaveBeenCalled();
    expect(mocks.conferirLoop).not.toHaveBeenCalled();
    esperarBotCalado();
  });

  it('devolvida ao bot (sem humano depois do corte), a mensagem seguinte é respondida', async () => {
    // A última rodada antes da devolução transbordou, mas a devolução zerou o pendente.
    mocks.lerSituacaoDaRodada.mockResolvedValue(
      situacao({
        ultimaSaidaManual: false,
        transbordoPendente: false,
        ultimaDecisao: 'transbordar',
      }),
    );

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      resultado: 'concluida',
      decisao: 'responder',
      respostaMensagemId: SAIDA,
    });

    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(1);
    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
  });

  it('pausado com prazo (modo `desativado`): calado com `bot_pausado`', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(situacao({}, { modoIa: 'desativado' }));

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual({
      resultado: 'ignorada',
      motivo: MOTIVOS_PARA_IGNORAR.BOT_PAUSADO,
    });

    esperarBotCalado();
  });
});

describe('motivoParaIgnorar: humano na conversa', () => {
  it('sem o sinal do transbordo (leitura antiga), a última rodada transbordada cala', () => {
    const antiga = situacao({ ultimaDecisao: 'transbordar' });

    delete antiga.transbordoPendente;

    expect(motivoParaIgnorar(antiga, AGORA)).toBe(MOTIVOS_PARA_IGNORAR.CONVERSA_COM_HUMANO);
  });

  it('com o sinal, só ele decide o transbordo', () => {
    expect(
      motivoParaIgnorar(
        situacao({ ultimaDecisao: 'transbordar', transbordoPendente: false }),
        AGORA,
      ),
    ).toBeNull();
  });
});
