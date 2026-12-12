import { Buffer } from 'node:buffer';

import { UnrecoverableError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITES_DA_LEITURA_DE_IMAGEM, MOTIVOS_DA_LEITURA } from '../constants.js';
import { lerImagemDaMensagem } from './leitura-de-imagem.service.js';

const mocks = vi.hoisted(() => ({
  buscarMensagemParaLer: vi.fn(),
  contarLeituras: vi.fn(),
  gravarLeitura: vi.fn(),
  gravarNaoLida: vi.fn(),
  lerArquivoDeSaida: vi.fn(),
  descreverImagemIA: vi.fn(),
  avisarConversa: vi.fn(),
  pedirRespostaDoBot: vi.fn(),
}));

vi.mock('../../bot/services/pedido.service.js', () => ({
  pedirRespostaDoBot: mocks.pedirRespostaDoBot,
}));

vi.mock('../../inbox/tempo-real.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarConversa: mocks.avisarConversa,
}));

vi.mock('../adapters/imagens.repository.js', () => ({
  buscarMensagemParaLer: mocks.buscarMensagemParaLer,
  contarLeituras: mocks.contarLeituras,
  gravarLeitura: mocks.gravarLeitura,
  gravarNaoLida: mocks.gravarNaoLida,
}));

vi.mock('../../canais/arquivo-de-saida.js', () => ({ lerArquivoDeSaida: mocks.lerArquivoDeSaida }));
vi.mock('../../services/ia.service.js', () => ({ descreverImagemIA: mocks.descreverImagemIA }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const JOB = { tenantId: TENANT, mensagemId: MENSAGEM };
const PNG = Uint8Array.from(Buffer.from('89504e470d0a1a0a00000000', 'hex'));
const SEGREDO_DA_IMAGEM = 'segredo-lido-na-imagem';
const ENTRADA = 2_900;
const SAIDA = 80;
const CUSTO = 0.25;
const CENTO_E_CINQUENTA = 15_000;
const TAMANHO_PEQUENO = 20;
const TOKENS = { entrada: ENTRADA, saida: SAIDA, cache: 0 };
const TRES_PRIMEIROS = 3;

const PRONTA = {
  tipo: 'imagem',
  direcao: 'entrada',
  conversaId: CONVERSA,
  arquivoId: ARQUIVO,
  erroCodigo: null,
  jaResolvida: false,
  ligado: true,
};

const RESPOSTA = {
  semIA: false,
  modelo: 'gpt-4o-mini',
  tokens: TOKENS,
  custoCentavos: CUSTO,
  texto: JSON.stringify({
    tipo: 'comprovante_de_pagamento',
    resumo: 'Comprovante de Pix',
    valor: 'R$ 150,00',
    data: '11/12',
    texto_lido: SEGREDO_DA_IMAGEM,
  }),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.buscarMensagemParaLer.mockResolvedValue(PRONTA);
  mocks.contarLeituras.mockResolvedValue({ naConversaNaHora: 0, noTenantNoDia: 0 });

  mocks.lerArquivoDeSaida.mockResolvedValue({
    mime: 'image/png',
    tamanho: PNG.length,
    conteudo: PNG,
  });

  mocks.descreverImagemIA.mockResolvedValue(RESPOSTA);
  mocks.gravarLeitura.mockResolvedValue(true);
  mocks.gravarNaoLida.mockResolvedValue(undefined);
  mocks.avisarConversa.mockResolvedValue(undefined);
  mocks.pedirRespostaDoBot.mockResolvedValue(true);
});

describe('lerImagemDaMensagem', () => {
  it('comprovante: grava a leitura mascarada, avisa a conversa e pede a rodada', async () => {
    await expect(lerImagemDaMensagem(JOB)).resolves.toEqual({ resultado: 'lida' });

    expect(mocks.gravarLeitura).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        mensagemId: MENSAGEM,
        conversaId: CONVERSA,
        tipo: 'comprovante_de_pagamento',
        valorCentavos: CENTO_E_CINQUENTA,
        nota: 'Comprovante de pagamento detectado: R$ 150,00 em 11/12',
        modelo: 'gpt-4o-mini',
        tokensEntrada: TOKENS.entrada,
        tokensSaida: TOKENS.saida,
      }),
    );

    expect(mocks.avisarConversa.mock.calls[0].slice(0, TRES_PRIMEIROS)).toEqual([
      TENANT,
      CONVERSA,
      'conversa',
    ]);

    expect(mocks.pedirRespostaDoBot).toHaveBeenCalledWith({
      tenantId: TENANT,
      mensagemId: MENSAGEM,
      aposTranscricao: true,
    });
  });

  it('manda ao provedor o tipo real pelos bytes, não o MIME do arquivo', async () => {
    mocks.lerArquivoDeSaida.mockResolvedValue({
      mime: 'image/jpeg',
      tamanho: PNG.length,
      conteudo: PNG,
    });

    await lerImagemDaMensagem(JOB);

    expect(mocks.descreverImagemIA.mock.calls[0][0].imagem.mime).toBe('image/png');
  });

  it('desligado (padrão): não lê, não grava, não chama o provedor', async () => {
    mocks.buscarMensagemParaLer.mockResolvedValue({ ...PRONTA, ligado: false });

    await expect(lerImagemDaMensagem(JOB)).resolves.toEqual({ resultado: 'desligado' });

    expect(mocks.lerArquivoDeSaida).not.toHaveBeenCalled();
    expect(mocks.descreverImagemIA).not.toHaveBeenCalled();
    expect(mocks.gravarLeitura).not.toHaveBeenCalled();
    expect(mocks.gravarNaoLida).not.toHaveBeenCalled();
  });

  it.each([
    ['mensagem de áudio', { tipo: 'audio' }],
    ['mensagem enviada pela empresa', { direcao: 'saida' }],
    ['sem arquivo', { arquivoId: null }],
    ['mídia com erro', { erroCodigo: 'midia_indisponivel' }],
    ['já lida', { jaResolvida: true }],
  ])('%s: não faz nada', async (_nome, diferenca) => {
    mocks.buscarMensagemParaLer.mockResolvedValue({ ...PRONTA, ...diferenca });

    await expect(lerImagemDaMensagem(JOB)).resolves.toEqual({ resultado: 'ja_resolvida' });

    expect(mocks.descreverImagemIA).not.toHaveBeenCalled();
  });

  it('mensagem que não existe (ou de outro tenant)', async () => {
    mocks.buscarMensagemParaLer.mockResolvedValue(null);

    await expect(lerImagemDaMensagem(JOB)).resolves.toEqual({ resultado: 'mensagem_ausente' });
  });

  it('limite por conversa na hora: não chama o provedor e marca o motivo', async () => {
    mocks.contarLeituras.mockResolvedValue({
      naConversaNaHora: LIMITES_DA_LEITURA_DE_IMAGEM.POR_CONVERSA_NA_HORA,
      noTenantNoDia: 0,
    });

    await expect(lerImagemDaMensagem(JOB)).resolves.toEqual({
      resultado: 'nao_lida',
      motivo: MOTIVOS_DA_LEITURA.LIMITE_DA_CONVERSA,
    });

    expect(mocks.descreverImagemIA).not.toHaveBeenCalled();

    expect(mocks.gravarNaoLida).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      mensagemId: MENSAGEM,
      motivo: MOTIVOS_DA_LEITURA.LIMITE_DA_CONVERSA,
    });
  });

  it('limite por tenant no dia', async () => {
    mocks.contarLeituras.mockResolvedValue({
      naConversaNaHora: 0,
      noTenantNoDia: LIMITES_DA_LEITURA_DE_IMAGEM.POR_TENANT_NO_DIA,
    });

    await expect(lerImagemDaMensagem(JOB)).resolves.toMatchObject({
      motivo: MOTIVOS_DA_LEITURA.LIMITE_DO_DIA,
    });

    expect(mocks.descreverImagemIA).not.toHaveBeenCalled();
  });

  it('imagem acima do tamanho: não vai ao provedor', async () => {
    mocks.lerArquivoDeSaida.mockResolvedValue({
      mime: 'image/png',
      tamanho: LIMITES_DA_LEITURA_DE_IMAGEM.BYTES + 1,
      conteudo: PNG,
    });

    await expect(lerImagemDaMensagem(JOB)).resolves.toMatchObject({
      motivo: MOTIVOS_DA_LEITURA.ACIMA_DO_LIMITE,
    });

    expect(mocks.descreverImagemIA).not.toHaveBeenCalled();
  });

  it('arquivo que não é imagem pela assinatura: não vai ao provedor', async () => {
    mocks.lerArquivoDeSaida.mockResolvedValue({
      mime: 'image/png',
      tamanho: TAMANHO_PEQUENO,
      conteudo: new globalThis.TextEncoder().encode('%PDF-1.4 nao eh imagem'),
    });

    await expect(lerImagemDaMensagem(JOB)).resolves.toMatchObject({
      motivo: MOTIVOS_DA_LEITURA.TIPO_INVALIDO,
    });

    expect(mocks.descreverImagemIA).not.toHaveBeenCalled();
  });

  it('sem visão configurada ou sem teto de IA: não lida, sem erro', async () => {
    mocks.descreverImagemIA.mockResolvedValueOnce({ semIA: true, motivo: 'visao_nao_configurada' });
    mocks.descreverImagemIA.mockResolvedValueOnce({ semIA: true, motivo: 'teto_mensal' });

    await expect(lerImagemDaMensagem(JOB)).resolves.toMatchObject({
      motivo: MOTIVOS_DA_LEITURA.SEM_VISAO,
    });

    await expect(lerImagemDaMensagem(JOB)).resolves.toMatchObject({
      motivo: MOTIVOS_DA_LEITURA.SEM_IA,
    });

    expect(mocks.gravarLeitura).not.toHaveBeenCalled();
  });

  it('resposta do modelo que não é o JSON: não lida (falhou)', async () => {
    mocks.descreverImagemIA.mockResolvedValue({ ...RESPOSTA, texto: 'não sei' });

    await expect(lerImagemDaMensagem(JOB)).resolves.toMatchObject({
      motivo: MOTIVOS_DA_LEITURA.FALHOU,
    });

    expect(mocks.pedirRespostaDoBot).not.toHaveBeenCalled();
  });

  it('falha transitória relança (o BullMQ repete) e não marca', async () => {
    const erro = Object.assign(new Error('rede'), { transitorio: true, codigo: 'rede' });

    mocks.descreverImagemIA.mockRejectedValue(erro);

    await expect(lerImagemDaMensagem(JOB)).rejects.toBe(erro);

    expect(mocks.gravarNaoLida).not.toHaveBeenCalled();
  });

  it('falha definitiva vira UnrecoverableError e marca; na última tentativa também marca', async () => {
    mocks.descreverImagemIA.mockRejectedValue(
      Object.assign(new Error('x'), { transitorio: false, codigo: 'http_400' }),
    );

    await expect(lerImagemDaMensagem(JOB)).rejects.toBeInstanceOf(UnrecoverableError);

    expect(mocks.gravarNaoLida).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ motivo: MOTIVOS_DA_LEITURA.FALHOU }),
    );

    mocks.gravarNaoLida.mockClear();

    mocks.descreverImagemIA.mockRejectedValue(
      Object.assign(new Error('x'), { transitorio: true, codigo: 'http_503' }),
    );

    await expect(lerImagemDaMensagem(JOB, { tentativaFinal: true })).resolves.toMatchObject({
      resultado: 'nao_lida',
    });

    expect(mocks.gravarNaoLida).toHaveBeenCalledTimes(1);
  });

  it('a imagem e o que foi lido nunca vão para o log', async () => {
    mocks.descreverImagemIA.mockRejectedValue(
      Object.assign(new Error(SEGREDO_DA_IMAGEM), { transitorio: false, codigo: 'http_400' }),
    );

    await expect(lerImagemDaMensagem(JOB)).rejects.toBeInstanceOf(UnrecoverableError);

    const logado = [console.warn, console.error]
      .flatMap((funcao) => vi.mocked(funcao).mock.calls)
      .flat()
      .map(String)
      .join('\n');

    expect(logado).not.toContain(SEGREDO_DA_IMAGEM);
  });

  it('a leitura não foi gravada (mídia sumiu na anonimização): não avisa nem pede rodada', async () => {
    mocks.gravarLeitura.mockResolvedValue(false);

    await expect(lerImagemDaMensagem(JOB)).resolves.toEqual({ resultado: 'ja_resolvida' });

    expect(mocks.pedirRespostaDoBot).not.toHaveBeenCalled();
  });
});
