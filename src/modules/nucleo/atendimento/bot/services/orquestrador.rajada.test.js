/**
 * R-27 pelo orquestrador: texto e áudio na mesma rajada. Com áudio recente sem transcrição, a
 * rodada se adia (sem IA, sem rodada, sem envio) e volta com o número do adiamento; passado o
 * teto, esgotados os adiamentos ou com a fila fora, responde com o que tem texto. A rajada já
 * respondida por outra rodada não responde de novo. Vale para `autopilot` e `shadow`. O SQL dos
 * sinais (`audioSemTranscricao`, `rajadaJaRespondida`) e a trava da tomada estão em
 * `transcricao-rodada.db.test.js`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ESPERA_DA_TRANSCRICAO, MOTIVOS_PARA_IGNORAR } from '../constants.js';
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
  adiarRespostaDoBot: vi.fn(),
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

vi.mock('./pedido.service.js', () => ({ adiarRespostaDoBot: mocks.adiarRespostaDoBot }));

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
  mocks.adiarRespostaDoBot.mockResolvedValue(true);

  mocks.gerarRespostaIA.mockResolvedValue({
    semIA: false,
    texto: JSON.stringify({ decisao: 'responder', resposta: 'Estamos sim!' }),
    modelo: 'gpt-4o-mini',
    tokens: { entrada: 1, saida: 1, cache: 0 },
    custoCentavos: 0,
  });
});

const FEITOS = 3;
const ADIADA = { resultado: 'ignorada', motivo: MOTIVOS_PARA_IGNORAR.AGUARDANDO_TRANSCRICAO };

/** Nada do bot aconteceu além do adiamento: sem IA, sem rodada, sem envio, sem rascunho. */
const esperarSemResposta = () => {
  expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  expect(mocks.tomarRodada).not.toHaveBeenCalled();
  expect(mocks.registrarDecisao).not.toHaveBeenCalled();
  expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  expect(mocks.guardarRascunho).not.toHaveBeenCalled();
};

/** A resposta saiu uma vez, pelo envio (autopilot) ou pelo rascunho (shadow). */
const esperarUmaResposta = (modoIa) => {
  expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(1);

  if (modoIa === 'autopilot') {
    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
    expect(mocks.guardarRascunho).not.toHaveBeenCalled();
  } else {
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    expect(mocks.guardarRascunho).toHaveBeenCalledTimes(1);
  }
};

describe('motivoParaIgnorar: rajada e áudio sem transcrição (R-27)', () => {
  it('áudio recente sem transcrição: aguardando_transcricao', () => {
    expect(motivoParaIgnorar(situacao({ audioSemTranscricao: true }), AGORA)).toBe(
      MOTIVOS_PARA_IGNORAR.AGUARDANDO_TRANSCRICAO,
    );
  });

  it('outra rodada aberta depois desta mensagem: rajada_ja_respondida', () => {
    expect(motivoParaIgnorar(situacao({ rajadaJaRespondida: true }), AGORA)).toBe(
      MOTIVOS_PARA_IGNORAR.RAJADA_JA_RESPONDIDA,
    );
  });

  it('os motivos que calam vêm antes da espera do áudio', () => {
    const todos = { audioSemTranscricao: true, rajadaJaRespondida: true };

    expect(motivoParaIgnorar(situacao({ ...todos, haEntradaMaisNova: true }), AGORA)).toBe(
      MOTIVOS_PARA_IGNORAR.MENSAGEM_SUPERADA,
    );

    expect(motivoParaIgnorar(situacao(todos), AGORA)).toBe(
      MOTIVOS_PARA_IGNORAR.RAJADA_JA_RESPONDIDA,
    );

    expect(motivoParaIgnorar(situacao({ ...todos, ultimaSaidaManual: true }), AGORA)).toBe(
      MOTIVOS_PARA_IGNORAR.CONVERSA_COM_HUMANO,
    );
  });
});

describe.each(['autopilot', 'shadow'])('R-27 no modo %s', (modoIa) => {
  it('texto com áudio pendente: a rodada se adia e volta com o próximo número', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(
      situacao({ audioSemTranscricao: true }, { modoIa }),
    );

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual(ADIADA);

    expect(mocks.adiarRespostaDoBot).toHaveBeenLastCalledWith({
      tenantId: TENANT,
      mensagemId: MENSAGEM,
      adiamento: 1,
    });

    await expect(
      responderMensagem({ ...JOB, adiamento: FEITOS }, { agora: AGORA }),
    ).resolves.toEqual(ADIADA);

    expect(mocks.adiarRespostaDoBot).toHaveBeenLastCalledWith({
      tenantId: TENANT,
      mensagemId: MENSAGEM,
      adiamento: FEITOS + 1,
    });

    esperarSemResposta();
  });

  it('texto + áudio: adia, o áudio transcrito responde uma vez com os dois, o texto adiado fica superado', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValueOnce(
      situacao({ audioSemTranscricao: true }, { modoIa }),
    );

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual(ADIADA);

    // A rodada do áudio transcrito: o histórico tem o texto e a transcrição.
    mocks.lerHistorico.mockResolvedValue([
      { direcao: 'entrada', tipo: 'texto', texto: 'Quero saber do pedido' },
      { direcao: 'entrada', tipo: 'audio', texto: 'É o pedido 123' },
    ]);

    mocks.lerSituacaoDaRodada.mockResolvedValueOnce(situacao({}, { modoIa }));

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      resultado: 'concluida',
    });

    const pedidoAoModelo = JSON.stringify(mocks.gerarRespostaIA.mock.calls[0][0].mensagens);

    expect(pedidoAoModelo).toContain('Quero saber do pedido');
    expect(pedidoAoModelo).toContain('É o pedido 123');

    // O texto adiado volta: o áudio transcrito é mais novo.
    mocks.lerSituacaoDaRodada.mockResolvedValueOnce(
      situacao({ haEntradaMaisNova: true }, { modoIa }),
    );

    await expect(responderMensagem({ ...JOB, adiamento: 1 }, { agora: AGORA })).resolves.toEqual({
      resultado: 'ignorada',
      motivo: MOTIVOS_PARA_IGNORAR.MENSAGEM_SUPERADA,
    });

    esperarUmaResposta(modoIa);
  });

  it('transcrição falhou (o sinal some): o texto adiado responde sozinho, sem travar', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValueOnce(
      situacao({ audioSemTranscricao: true }, { modoIa }),
    );

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual(ADIADA);

    mocks.lerSituacaoDaRodada.mockResolvedValueOnce(situacao({}, { modoIa }));

    await expect(
      responderMensagem({ ...JOB, adiamento: 1 }, { agora: AGORA }),
    ).resolves.toMatchObject({ resultado: 'concluida' });

    esperarUmaResposta(modoIa);
  });

  it('adiamentos esgotados: responde com o que tem texto, sem adiar de novo', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(
      situacao({ audioSemTranscricao: true }, { modoIa }),
    );

    await expect(
      responderMensagem(
        { ...JOB, adiamento: ESPERA_DA_TRANSCRICAO.MAX_ADIAMENTOS },
        { agora: AGORA },
      ),
    ).resolves.toMatchObject({ resultado: 'concluida' });

    expect(mocks.adiarRespostaDoBot).not.toHaveBeenCalled();
    esperarUmaResposta(modoIa);
  });

  it('fila fora ao adiar: responde na hora (a mensagem não fica sem rodada)', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(
      situacao({ audioSemTranscricao: true }, { modoIa }),
    );

    mocks.adiarRespostaDoBot.mockResolvedValue(false);

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      resultado: 'concluida',
    });

    esperarUmaResposta(modoIa);
  });

  it('duas mensagens rápidas: a segunda, já coberta por outra rodada, não responde de novo', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(situacao({ rajadaJaRespondida: true }, { modoIa }));

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual({
      resultado: 'ignorada',
      motivo: MOTIVOS_PARA_IGNORAR.RAJADA_JA_RESPONDIDA,
    });

    expect(mocks.adiarRespostaDoBot).not.toHaveBeenCalled();
    esperarSemResposta();
  });

  it('corrida na tomada: a trava da conversa recusa a segunda rodada da rajada', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(situacao({}, { modoIa }));
    mocks.tomarRodada.mockResolvedValue(null);

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual({
      resultado: 'ignorada',
      motivo: MOTIVOS_PARA_IGNORAR.RODADA_JA_FEITA,
    });

    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  });

  it('bot desligado: não adia (nada a esperar)', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(
      situacao({ audioSemTranscricao: true }, { modoIa }),
    );

    mocks.botEstaLigado.mockResolvedValue(false);

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toEqual({
      resultado: 'ignorada',
      motivo: MOTIVOS_PARA_IGNORAR.BOT_DESLIGADO,
    });

    expect(mocks.adiarRespostaDoBot).not.toHaveBeenCalled();
    esperarSemResposta();
  });
});
