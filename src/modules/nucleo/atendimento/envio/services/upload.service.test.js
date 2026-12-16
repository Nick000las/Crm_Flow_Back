/**
 * @file Testes do upload de mídia do atendente (INB-09): visibilidade, MIME e tamanho pelos
 * limites do canal, gravação pelo C5 no módulo atendimento.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { guardarArquivo } from '#core/armazenamento/armazenamento.js';
import { LIMITES_DO_WHATSAPP } from '#modules/nucleo/atendimento/canais/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { buscarConversaParaEnvio } from '../adapters/envio.repository.js';
import { subirArquivoDoAtendente } from './upload.service.js';

vi.mock('#core/armazenamento/armazenamento.js', () => ({ guardarArquivo: vi.fn() }));
vi.mock('../adapters/envio.repository.js', () => ({ buscarConversaParaEnvio: vi.fn() }));

const TAMANHO_PEQUENO = 10;
const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000c2';
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const LEITOR = { usuarioId: USUARIO, papel: 'OPERADOR' };

const pedido = (arquivo, leitor = LEITOR) => ({
  tenantId: TENANT,
  conversaId: CONVERSA,
  leitor,
  arquivo: {
    buffer: new Uint8Array(TAMANHO_PEQUENO),
    mime: 'image/png',
    nome: 'a.png',
    ...arquivo,
  },
});

beforeEach(() => {
  vi.clearAllMocks();

  buscarConversaParaEnvio.mockResolvedValue({
    id: CONVERSA,
    canalId: 'c',
    canalTipo: 'whatsapp',
    status: 'aberta',
    responsavelId: null,
  });

  guardarArquivo.mockResolvedValue({ arquivoId: ARQUIVO, estado: 'disponivel' });
});

describe('subirArquivoDoAtendente', () => {
  it.each([
    ['image/png', 'imagem'],
    ['audio/ogg; codecs=opus', 'audio'],
    ['audio/ogg;codecs=opus', 'audio'],
    ['audio/mp4;codecs=mp4a.40.2', 'audio'],
    ['application/pdf', 'documento'],
  ])('aceita %s como %s e grava no módulo atendimento', async (mime, midia) => {
    const resultado = await subirArquivoDoAtendente(pedido({ mime }));

    expect(resultado).toMatchObject({ arquivoId: ARQUIVO, midia });

    expect(guardarArquivo).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT, modulo: 'atendimento' }),
    );
  });

  it.each(['video/mp4', 'image/webp', 'text/html', 'audio/webm', 'audio/webm;codecs=opus'])(
    'recusa %s com 400 no campo mime',
    async (mime) => {
      await expect(subirArquivoDoAtendente(pedido({ mime }))).rejects.toMatchObject({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        fields: { mime: expect.any(Array) },
      });

      expect(guardarArquivo).not.toHaveBeenCalled();
    },
  );

  it('recusa imagem acima do limite do canal (campo tamanho)', async () => {
    const buffer = new Uint8Array(LIMITES_DO_WHATSAPP.midiaMaxBytes.imagem + 1);

    await expect(subirArquivoDoAtendente(pedido({ buffer }))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { tamanho: expect.any(Array) },
    });

    expect(guardarArquivo).not.toHaveBeenCalled();
  });

  it('recusa arquivo vazio', async () => {
    await expect(
      subirArquivoDoAtendente(pedido({ buffer: new Uint8Array(0) })),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { tamanho: expect.any(Array) },
    });
  });

  it('conversa inexistente ou de outro operador: 404', async () => {
    buscarConversaParaEnvio.mockResolvedValueOnce(null);

    await expect(subirArquivoDoAtendente(pedido({}))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    buscarConversaParaEnvio.mockResolvedValueOnce({
      id: CONVERSA,
      canalTipo: 'whatsapp',
      responsavelId: OUTRO,
    });

    await expect(subirArquivoDoAtendente(pedido({}))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(guardarArquivo).not.toHaveBeenCalled();
  });

  it('arquivo indisponível no C5 (cota/provedor): 503, sem devolver o id', async () => {
    guardarArquivo.mockResolvedValue({ arquivoId: ARQUIVO, estado: 'indisponivel' });

    await expect(subirArquivoDoAtendente(pedido({}))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    });
  });

  it('erro do C5 (assinatura inválida) sobe como 400', async () => {
    const erro = Object.assign(new Error('x'), { statusCode: HTTP_STATUS.BAD_REQUEST });

    guardarArquivo.mockRejectedValue(erro);

    await expect(subirArquivoDoAtendente(pedido({}))).rejects.toBe(erro);
  });
});

describe('subirArquivoDoAtendente por papel (EQP-06, S1-E05)', () => {
  it.each([
    ['DONO', OUTRO, true],
    ['OPERADOR', USUARIO, true],
    ['OPERADOR', null, true],
    ['OPERADOR', OUTRO, false],
    ['BOT', null, false],
  ])('%s, conversa com responsável %s: grava = %s', async (papel, responsavelId, grava) => {
    buscarConversaParaEnvio.mockResolvedValue({
      id: CONVERSA,
      canalId: 'c',
      canalTipo: 'whatsapp',
      status: 'aberta',
      responsavelId,
    });

    const resultado = await subirArquivoDoAtendente(
      pedido({}, { usuarioId: USUARIO, papel }),
    ).catch((e) => e);

    if (grava) {
      expect(resultado).toMatchObject({ arquivoId: ARQUIVO });
    } else {
      expect(resultado.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
      expect(guardarArquivo).not.toHaveBeenCalled();
    }
  });
});
