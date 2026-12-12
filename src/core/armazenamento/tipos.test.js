import { Buffer } from 'node:buffer';
import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { RECUSAS, TETO_POR_ARQUIVO_BYTES, TIPOS_ACEITOS, TIPOS_SOB_PEDIDO } from './constants.js';
import { amostra, AMOSTRAS } from './testing/amostras.js';
import {
  conferirAssinatura,
  disposicaoDoMime,
  lerConteudo,
  normalizarMime,
  validarExtensao,
  validarMime,
} from './tipos.js';

/** Quadro MP3 sem ID3: começa no sync 0xFFE. */
const SYNC_MP3 = Buffer.from('fffb9064', 'hex');
const ENCHIMENTO = 8;
const QUARTOS = 4;

/** @param {() => unknown} fn */
function motivoDaRecusa(fn) {
  try {
    fn();
  } catch (erro) {
    return /** @type {{ details?: { motivo?: string } }} */ (erro).details?.motivo;
  }

  return null;
}

describe('MIME aceito', () => {
  it('a amostra cobre todos os tipos da lista', () => {
    expect(Object.keys(AMOSTRAS).sort()).toEqual(Object.keys(TIPOS_ACEITOS).sort());
  });

  it('tira parâmetros e normaliza a caixa', () => {
    expect(normalizarMime('audio/ogg; codecs=opus')).toBe('audio/ogg');
    expect(validarMime('Audio/OGG; codecs=opus')).toBe('audio/ogg');
  });

  it.each(['image/gif', 'application/zip', 'text/html', '', undefined])(
    'recusa %s com 400 VALIDATION_ERROR',
    (mime) => {
      expect(() => validarMime(mime)).toThrow(
        expect.objectContaining({ statusCode: HTTP_STATUS.BAD_REQUEST }),
      );

      expect(motivoDaRecusa(() => validarMime(mime))).toBe(RECUSAS.TIPO_NAO_ACEITO);
    },
  );
});

describe('extensão contra o MIME', () => {
  it('aceita a extensão esperada, em qualquer caixa, e nome sem extensão', () => {
    expect(() => validarExtensao('image/jpeg', 'FOTO.JPEG')).not.toThrow();
    expect(() => validarExtensao('audio/ogg', 'voz.opus')).not.toThrow();
    expect(() => validarExtensao('audio/mp4', 'nota.m4a')).not.toThrow();
    expect(() => validarExtensao('application/pdf', 'contrato')).not.toThrow();
    expect(() => validarExtensao('application/pdf', undefined)).not.toThrow();
  });

  it('recusa extensão que não bate', () => {
    expect(motivoDaRecusa(() => validarExtensao('image/png', 'foto.jpg'))).toBe(
      RECUSAS.EXTENSAO_NAO_BATE,
    );

    expect(motivoDaRecusa(() => validarExtensao('application/pdf', 'virus.pdf.exe'))).toBe(
      RECUSAS.EXTENSAO_NAO_BATE,
    );
  });
});

describe('assinatura dos bytes', () => {
  it.each(Object.keys(AMOSTRAS))('%s com a assinatura certa passa', (mime) => {
    expect(() => conferirAssinatura(mime, amostra(mime))).not.toThrow();
  });

  it('MP3 também passa pelo sync de quadro 0xFFE', () => {
    expect(() =>
      conferirAssinatura('audio/mpeg', Buffer.concat([SYNC_MP3, Buffer.alloc(ENCHIMENTO)])),
    ).not.toThrow();
  });

  it.each([
    ['image/png', 'image/jpeg'],
    ['application/pdf', 'image/png'],
    ['image/webp', 'audio/ogg'],
    ['video/mp4', 'application/pdf'],
    ['audio/amr', 'audio/ogg'],
  ])('%s com bytes de %s é recusado', (mime, outro) => {
    expect(motivoDaRecusa(() => conferirAssinatura(mime, amostra(outro)))).toBe(
      RECUSAS.ASSINATURA_NAO_BATE,
    );
  });

  it('RIFF sem WEBP (ex.: WAV) não passa como webp', () => {
    const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(QUARTOS), Buffer.from('WAVE')]);

    expect(motivoDaRecusa(() => conferirAssinatura('image/webp', wav))).toBe(
      RECUSAS.ASSINATURA_NAO_BATE,
    );
  });

  it('arquivo vazio é recusado', () => {
    expect(motivoDaRecusa(() => conferirAssinatura('image/png', Buffer.alloc(0)))).toBe(
      RECUSAS.SEM_CONTEUDO,
    );
  });
});

describe('leitura com teto', () => {
  it('lê o stream inteiro e conta os bytes de verdade', async () => {
    const pedacos = [Buffer.from('%PDF'), Buffer.from('-1.7 resto')];
    const conteudo = await lerConteudo({ stream: Readable.from(pedacos) });

    expect(conteudo.toString()).toBe('%PDF-1.7 resto');
  });

  it('para de ler e recusa quando o stream passa do teto', async () => {
    const pedaco = Buffer.alloc(TETO_POR_ARQUIVO_BYTES / QUARTOS);
    let lidos = 0;
    const LIMITE_DE_PEDACOS = 100;

    async function* infinito() {
      while (lidos < LIMITE_DE_PEDACOS) {
        lidos += 1;
        yield pedaco;
      }
    }

    await expect(lerConteudo({ stream: infinito() })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      details: { motivo: RECUSAS.ACIMA_DO_TETO },
    });

    const PEDACOS_ATE_PASSAR = 5;

    expect(lidos).toBe(PEDACOS_ATE_PASSAR);
  });

  it('buffer acima do teto é recusado', async () => {
    await expect(
      lerConteudo({ buffer: Buffer.alloc(TETO_POR_ARQUIVO_BYTES + 1) }),
    ).rejects.toMatchObject({ details: { motivo: RECUSAS.ACIMA_DO_TETO } });
  });

  it('sem buffer nem stream é recusado', async () => {
    await expect(lerConteudo({})).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });
});

describe('disposição', () => {
  it('inline para mídia e attachment para PDF', () => {
    expect(disposicaoDoMime('image/png')).toBe('inline');
    expect(disposicaoDoMime('audio/ogg')).toBe('inline');
    expect(disposicaoDoMime('video/mp4')).toBe('inline');
    expect(disposicaoDoMime('application/pdf')).toBe('attachment');
  });
});

describe('tipos sob pedido (DOCX e TXT da base de conhecimento)', () => {
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const ZIP = Buffer.from('504b0304140000000800', 'hex');

  it('fora da lista geral: só entram quando o módulo pede', () => {
    expect(Object.keys(TIPOS_SOB_PEDIDO).some((mime) => Object.hasOwn(TIPOS_ACEITOS, mime))).toBe(
      false,
    );

    expect(motivoDaRecusa(() => validarMime(DOCX))).toBe(RECUSAS.TIPO_NAO_ACEITO);
    expect(motivoDaRecusa(() => validarMime('text/plain'))).toBe(RECUSAS.TIPO_NAO_ACEITO);
    expect(validarMime(DOCX, [DOCX])).toBe(DOCX);
    expect(validarMime('text/plain; charset=utf-8', ['text/plain'])).toBe('text/plain');
  });

  it('pedir um MIME que não é sob pedido não o libera', () => {
    expect(motivoDaRecusa(() => validarMime('text/html', ['text/html']))).toBe(
      RECUSAS.TIPO_NAO_ACEITO,
    );
  });

  it('DOCX exige o ZIP nos bytes e a extensão docx', () => {
    expect(() => conferirAssinatura(DOCX, ZIP)).not.toThrow();

    expect(motivoDaRecusa(() => conferirAssinatura(DOCX, amostra('application/pdf')))).toBe(
      RECUSAS.ASSINATURA_NAO_BATE,
    );

    expect(() => validarExtensao(DOCX, 'manual.DOCX')).not.toThrow();

    expect(motivoDaRecusa(() => validarExtensao(DOCX, 'manual.pdf'))).toBe(
      RECUSAS.EXTENSAO_NAO_BATE,
    );
  });

  it('TXT sem byte nulo passa; com byte nulo (binário) é recusado', () => {
    expect(() => conferirAssinatura('text/plain', Buffer.from('Olá, preços'))).not.toThrow();

    expect(motivoDaRecusa(() => conferirAssinatura('text/plain', Buffer.from('A\u0000B')))).toBe(
      RECUSAS.ASSINATURA_NAO_BATE,
    );
  });

  it('documento vai como anexo', () => {
    expect(disposicaoDoMime(DOCX)).toBe('attachment');
    expect(disposicaoDoMime('text/plain')).toBe('attachment');
  });
});
