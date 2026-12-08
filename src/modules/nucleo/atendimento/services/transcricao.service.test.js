import { UnrecoverableError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITE_DO_AUDIO, MOTIVOS_DA_TRANSCRICAO } from '../transcricao/constants.js';
import { transcreverMensagem } from './transcricao.service.js';

const mocks = vi.hoisted(() => ({
  buscarMensagemParaTranscrever: vi.fn(),
  gravarTranscricao: vi.fn(),
  marcarTranscricaoNaoFeita: vi.fn(),
  lerArquivoDeSaida: vi.fn(),
  transcreverAudioIA: vi.fn(),
  avisarConversa: vi.fn(),
  pedirRespostaDoBot: vi.fn(),
}));

vi.mock('../bot/services/pedido.service.js', () => ({
  pedirRespostaDoBot: mocks.pedirRespostaDoBot,
}));

vi.mock('../inbox/tempo-real.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarConversa: mocks.avisarConversa,
}));

vi.mock('../adapters/transcricao.repository.js', () => ({
  buscarMensagemParaTranscrever: mocks.buscarMensagemParaTranscrever,
  gravarTranscricao: mocks.gravarTranscricao,
  marcarTranscricaoNaoFeita: mocks.marcarTranscricaoNaoFeita,
}));

vi.mock('../canais/arquivo-de-saida.js', () => ({ lerArquivoDeSaida: mocks.lerArquivoDeSaida }));
vi.mock('./ia.service.js', () => ({ transcreverAudioIA: mocks.transcreverAudioIA }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const JOB = { tenantId: TENANT, mensagemId: MENSAGEM };
const TRES_BYTES = 3;
const TRES_PRIMEIROS = 3;
const BYTES = new Uint8Array(TRES_BYTES);

const PRONTA = {
  tipo: 'audio',
  direcao: 'entrada',
  conversaId: CONVERSA,
  arquivoId: ARQUIVO,
  transcricao: null,
  erroCodigo: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.buscarMensagemParaTranscrever.mockResolvedValue(PRONTA);

  mocks.lerArquivoDeSaida.mockResolvedValue({
    mime: 'audio/ogg',
    tamanho: BYTES.length,
    conteudo: BYTES,
  });

  mocks.transcreverAudioIA.mockResolvedValue({ semIA: false, texto: ' olá, tudo bem? ' });
  mocks.gravarTranscricao.mockResolvedValue(true);
  mocks.avisarConversa.mockResolvedValue(undefined);
  mocks.pedirRespostaDoBot.mockResolvedValue(true);
});

describe('transcreverMensagem', () => {
  it('transcrição gravada avisa `conversa` (C12) com a conversa da mensagem', async () => {
    await transcreverMensagem(JOB);

    expect(mocks.avisarConversa).toHaveBeenCalledTimes(1);

    expect(mocks.avisarConversa.mock.calls[0].slice(0, TRES_PRIMEIROS)).toEqual([
      TENANT,
      CONVERSA,
      'conversa',
    ]);
  });

  it('texto que não foi gravado (já havia) não avisa', async () => {
    mocks.gravarTranscricao.mockResolvedValue(false);

    await expect(transcreverMensagem(JOB)).resolves.toEqual({ resultado: 'ja_resolvida' });
    expect(mocks.avisarConversa).not.toHaveBeenCalled();
  });

  it('áudio sem fala não grava nem avisa', async () => {
    mocks.transcreverAudioIA.mockResolvedValue({ semIA: false, texto: '   ' });

    await transcreverMensagem(JOB);

    expect(mocks.avisarConversa).not.toHaveBeenCalled();
  });

  it('uma falha do aviso não derruba a transcrição', async () => {
    mocks.avisarConversa.mockRejectedValue(new Error('redis fora'));

    await expect(transcreverMensagem(JOB)).resolves.toEqual({ resultado: 'transcrita' });
  });

  it('lê o arquivo pelo C5, transcreve e grava o texto', async () => {
    await expect(transcreverMensagem(JOB)).resolves.toEqual({ resultado: 'transcrita' });

    expect(mocks.lerArquivoDeSaida).toHaveBeenCalledWith({ tenantId: TENANT, arquivoId: ARQUIVO });

    expect(mocks.transcreverAudioIA).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      mensagemId: MENSAGEM,
      audio: { buffer: BYTES, mime: 'audio/ogg', nome: `${MENSAGEM}.ogg` },
    });

    expect(mocks.gravarTranscricao).toHaveBeenCalledWith(TENANT, MENSAGEM, 'olá, tudo bem?');
  });

  it.each([
    ['sem mensagem', null, 'mensagem_ausente'],
    ['já com texto', { ...PRONTA, transcricao: 'pronto' }, 'ja_resolvida'],
    ['sem arquivo', { ...PRONTA, arquivoId: null }, 'ja_resolvida'],
    ['com motivo marcado', { ...PRONTA, erroCodigo: 'transcricao_falhou' }, 'ja_resolvida'],
    ['não é áudio', { ...PRONTA, tipo: 'imagem' }, 'ja_resolvida'],
    ['é de saída', { ...PRONTA, direcao: 'saida' }, 'ja_resolvida'],
  ])('não refaz nem chama o provedor: %s', async (_nome, mensagem, resultado) => {
    mocks.buscarMensagemParaTranscrever.mockResolvedValue(mensagem);

    await expect(transcreverMensagem(JOB)).resolves.toEqual({ resultado });

    expect(mocks.lerArquivoDeSaida).not.toHaveBeenCalled();
    expect(mocks.transcreverAudioIA).not.toHaveBeenCalled();
  });

  it('acima do limite: não transcreve e marca o motivo', async () => {
    mocks.lerArquivoDeSaida.mockResolvedValue({
      mime: 'audio/ogg',
      tamanho: LIMITE_DO_AUDIO.BYTES + 1,
      conteudo: BYTES,
    });

    await expect(transcreverMensagem(JOB)).resolves.toEqual({ resultado: 'acima_do_limite' });

    expect(mocks.transcreverAudioIA).not.toHaveBeenCalled();

    expect(mocks.marcarTranscricaoNaoFeita).toHaveBeenCalledWith(
      TENANT,
      MENSAGEM,
      MOTIVOS_DA_TRANSCRICAO.ACIMA_DO_LIMITE,
    );
  });

  it('teto atingido: não falha, não grava e não marca', async () => {
    mocks.transcreverAudioIA.mockResolvedValue({ semIA: true, motivo: 'teto_mensal' });

    await expect(transcreverMensagem(JOB)).resolves.toEqual({
      resultado: 'sem_ia',
      motivo: 'teto_mensal',
    });

    expect(mocks.gravarTranscricao).not.toHaveBeenCalled();
    expect(mocks.marcarTranscricaoNaoFeita).not.toHaveBeenCalled();
  });

  it('áudio sem fala: conclui sem gravar texto vazio', async () => {
    mocks.transcreverAudioIA.mockResolvedValue({ semIA: false, texto: '  ' });

    await expect(transcreverMensagem(JOB)).resolves.toEqual({ resultado: 'transcrita' });

    expect(mocks.gravarTranscricao).not.toHaveBeenCalled();
  });

  it('falha transitória do provedor relança, sem marcar, até a última tentativa', async () => {
    const erro = Object.assign(new Error('IA: http_503'), {
      codigo: 'http_503',
      transitorio: true,
    });

    mocks.transcreverAudioIA.mockRejectedValue(erro);

    await expect(transcreverMensagem(JOB)).rejects.toBe(erro);
    expect(mocks.marcarTranscricaoNaoFeita).not.toHaveBeenCalled();

    await expect(transcreverMensagem(JOB, { tentativaFinal: true })).rejects.toBe(erro);

    expect(mocks.marcarTranscricaoNaoFeita).toHaveBeenCalledWith(
      TENANT,
      MENSAGEM,
      MOTIVOS_DA_TRANSCRICAO.FALHOU,
    );
  });

  it('falha definitiva do provedor não repete e marca o motivo', async () => {
    mocks.transcreverAudioIA.mockRejectedValue(
      Object.assign(new Error('IA: http_400'), { codigo: 'http_400', transitorio: false }),
    );

    await expect(transcreverMensagem(JOB)).rejects.toBeInstanceOf(UnrecoverableError);

    expect(mocks.marcarTranscricaoNaoFeita).toHaveBeenCalledWith(
      TENANT,
      MENSAGEM,
      MOTIVOS_DA_TRANSCRICAO.FALHOU,
    );
  });

  it('arquivo que o C5 não entrega (definitivo) não repete', async () => {
    mocks.lerArquivoDeSaida.mockRejectedValue(
      Object.assign(new Error('Canal: midia_invalida'), {
        codigo: 'midia_invalida',
        classe: 'definitivo',
      }),
    );

    await expect(transcreverMensagem(JOB)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(mocks.transcreverAudioIA).not.toHaveBeenCalled();
  });
});

describe('a conclusão da transcrição pede a rodada do bot', () => {
  const PEDIDO = { ...JOB, aposTranscricao: true };

  it('texto gravado: pede a rodada da mensagem, depois de gravar', async () => {
    await transcreverMensagem(JOB);

    expect(mocks.pedirRespostaDoBot).toHaveBeenCalledTimes(1);
    expect(mocks.pedirRespostaDoBot).toHaveBeenCalledWith(PEDIDO);

    expect(mocks.gravarTranscricao.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.pedirRespostaDoBot.mock.invocationCallOrder[0],
    );
  });

  it('job refeito com o texto já gravado (caiu antes de pedir): pede de novo', async () => {
    mocks.buscarMensagemParaTranscrever.mockResolvedValue({ ...PRONTA, transcricao: 'oi' });

    await expect(transcreverMensagem(JOB)).resolves.toEqual({ resultado: 'ja_resolvida' });
    expect(mocks.pedirRespostaDoBot).toHaveBeenCalledWith(PEDIDO);
  });

  it.each([
    ['sem fala', () => mocks.transcreverAudioIA.mockResolvedValue({ texto: ' ' })],
    ['sem IA', () => mocks.transcreverAudioIA.mockResolvedValue({ semIA: true })],
    ['outra execução gravou', () => mocks.gravarTranscricao.mockResolvedValue(false)],
    [
      'saída com texto',
      () =>
        mocks.buscarMensagemParaTranscrever.mockResolvedValue({
          ...PRONTA,
          direcao: 'saida',
          transcricao: 'oi',
        }),
    ],
  ])('não pede: %s', async (_caso, preparar) => {
    preparar();
    await transcreverMensagem(JOB);

    expect(mocks.pedirRespostaDoBot).not.toHaveBeenCalled();
  });
});
