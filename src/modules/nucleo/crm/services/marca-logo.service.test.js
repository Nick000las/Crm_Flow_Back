import { Buffer } from 'node:buffer';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarTemaDoTenant,
  gravarLogoNoTema,
  removerLogoDoTema,
} from '../adapters/crm-marca.repository.js';
import {
  MARCA_LOGO,
  obterLogoDaMarca,
  removerLogoDaMarca,
  salvarLogoDaMarca,
  validarLogoDoDono,
} from './marca-logo.service.js';

/**
 * Regras da logo do PDF (VEN-05): tipo por magic bytes, base64 canônico, teto de 200 KB e
 * escrita que só mexe na chave `logo`. O repositório é mockado; o SQL tem teste de banco.
 */

vi.mock('../adapters/crm-marca.repository.js', () => ({
  buscarTemaDoTenant: vi.fn(),
  gravarLogoNoTema: vi.fn(),
  removerLogoDoTema: vi.fn(),
}));

const NUMERO_NAO_TEXTO = 123;
const TENANT = '00000000-0000-0000-0000-000000000001';
const PNG_ASSINATURA = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG_ASSINATURA = Buffer.from('ffd8ff', 'hex');

const uri = (mime, bytes) => `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
const pngValido = uri('image/png', Buffer.concat([PNG_ASSINATURA, Buffer.from('IHDR-resto')]));
const jpegValido = uri('image/jpeg', Buffer.concat([JPEG_ASSINATURA, Buffer.from('resto')]));

/** Motivo do erro de validação: `details.motivo`, ou null se não lançou. */
function motivoDe(fn) {
  try {
    fn();
  } catch (erro) {
    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(erro.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    return erro.details?.motivo ?? null;
  }

  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('validarLogoDoDono', () => {
  it('aceita PNG e JPEG em data URI e devolve a mesma string', () => {
    expect(validarLogoDoDono(pngValido)).toBe(pngValido);
    expect(validarLogoDoDono(jpegValido)).toBe(jpegValido);
  });

  it('recusa SVG, mesmo com cara de imagem (sem script no PDF)', () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg onload="x()"></svg>').toString('base64')}`;

    expect(motivoDe(() => validarLogoDoDono(svg))).toBe(MARCA_LOGO.MOTIVOS.TIPO);
  });

  it('recusa GIF e WEBP declarados como imagem', () => {
    expect(motivoDe(() => validarLogoDoDono(uri('image/gif', Buffer.from('GIF89a'))))).toBe(
      MARCA_LOGO.MOTIVOS.TIPO,
    );

    expect(motivoDe(() => validarLogoDoDono(uri('image/webp', Buffer.from('RIFF'))))).toBe(
      MARCA_LOGO.MOTIVOS.TIPO,
    );
  });

  it('recusa PNG declarado que na verdade são outros bytes (magic bytes)', () => {
    const falso = uri('image/png', Buffer.from('<html>nao e png</html>'));

    expect(motivoDe(() => validarLogoDoDono(falso))).toBe(MARCA_LOGO.MOTIVOS.TIPO);
  });

  it('recusa JPEG com bytes de PNG', () => {
    const trocado = uri('image/jpeg', Buffer.concat([PNG_ASSINATURA, Buffer.from('x')]));

    expect(motivoDe(() => validarLogoDoDono(trocado))).toBe(MARCA_LOGO.MOTIVOS.TIPO);
  });

  it('recusa URL, texto e valores que não são string', () => {
    expect(motivoDe(() => validarLogoDoDono('https://exemplo.com/logo.png'))).toBe(
      MARCA_LOGO.MOTIVOS.FORMATO,
    );

    expect(motivoDe(() => validarLogoDoDono(NUMERO_NAO_TEXTO))).toBe(MARCA_LOGO.MOTIVOS.TIPO);
    expect(motivoDe(() => validarLogoDoDono(undefined))).toBe(MARCA_LOGO.MOTIVOS.TIPO);
  });

  it('recusa base64 que não é canônico (bits finais diferentes do re-encode)', () => {
    // `QR==` decodifica para o mesmo byte de `QQ==`, mas não é a forma canônica.
    expect(motivoDe(() => validarLogoDoDono('data:image/png;base64,QR=='))).toBe(
      MARCA_LOGO.MOTIVOS.FORMATO,
    );
  });

  it('recusa logo acima de 200 KB', () => {
    const grande = Buffer.concat([PNG_ASSINATURA, Buffer.alloc(MARCA_LOGO.TAMANHO_MAXIMO_BYTES)]);

    expect(motivoDe(() => validarLogoDoDono(uri('image/png', grande)))).toBe(
      MARCA_LOGO.MOTIVOS.TAMANHO,
    );
  });

  it('aceita logo exatamente no teto', () => {
    const noTeto = Buffer.concat([
      PNG_ASSINATURA,
      Buffer.alloc(MARCA_LOGO.TAMANHO_MAXIMO_BYTES - PNG_ASSINATURA.length),
    ]);

    expect(validarLogoDoDono(uri('image/png', noTeto))).toBeTypeOf('string');
  });
});

describe('obterLogoDaMarca', () => {
  it('devolve a logo do tema, e null quando não há ou o tema não é objeto', async () => {
    buscarTemaDoTenant.mockResolvedValueOnce({ cores: { primaria: '#112233' }, logo: pngValido });
    expect(await obterLogoDaMarca(TENANT)).toEqual({ logo: pngValido });

    buscarTemaDoTenant.mockResolvedValueOnce({ cores: {} });
    expect(await obterLogoDaMarca(TENANT)).toEqual({ logo: null });

    buscarTemaDoTenant.mockResolvedValueOnce(['lista']);
    expect(await obterLogoDaMarca(TENANT)).toEqual({ logo: null });
  });
});

describe('salvarLogoDaMarca e removerLogoDaMarca', () => {
  it('não chama o banco se a logo for inválida, e grava no tenant informado se for válida', async () => {
    await expect(
      salvarLogoDaMarca(TENANT, 'data:image/svg+xml;base64,PHN2Zz4='),
    ).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_ERROR });

    expect(gravarLogoNoTema).not.toHaveBeenCalled();

    expect(await salvarLogoDaMarca(TENANT, pngValido)).toEqual({ logo: pngValido });
    expect(gravarLogoNoTema).toHaveBeenCalledWith(TENANT, pngValido);
  });

  it('remove a logo do tenant informado (idempotente)', async () => {
    expect(await removerLogoDaMarca(TENANT)).toEqual({ logo: null });
    expect(removerLogoDoTema).toHaveBeenCalledWith(TENANT);
  });
});
