import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { detectarTipo, sanearNome } from './deteccao.js';
import { docxDeTeste, pdfDeTeste, zipDeTeste } from './testing/amostras.js';

const DOIS = 2;
const DUZENTOS = 200;
const QUATRO = 4;
const TRES = 3;
const TREZENTOS = 300;

/** @param {() => unknown} fn */
function motivo(fn) {
  try {
    fn();
  } catch (erro) {
    expect(erro).toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    return /** @type {{ details?: { motivo?: string } }} */ (erro).details?.motivo;
  }

  return null;
}

describe('detectarTipo (pelo conteúdo)', () => {
  it('PDF, DOCX e TXT', () => {
    expect(detectarTipo(pdfDeTeste(['a'])).tipo).toBe('pdf');
    expect(detectarTipo(docxDeTeste(['a'])).tipo).toBe('docx');
    expect(detectarTipo(Buffer.from('Olá, mundo\n')).tipo).toBe('txt');
  });

  it('TXT em UTF-16 é guardado em UTF-8', () => {
    const { tipo, bytes } = detectarTipo(
      Buffer.concat([Buffer.from('fffe', 'hex'), Buffer.from('Olá', 'utf16le')]),
    );

    expect(tipo).toBe('txt');
    expect(bytes.toString('utf8')).toBe('Olá');
  });

  it('.doc antigo ou Office cifrado (OLE): protegido_por_senha', () => {
    expect(motivo(() => detectarTipo(Buffer.from('d0cf11e0a1b11ae10000', 'hex')))).toBe(
      'protegido_por_senha',
    );
  });

  it('ZIP que não é DOCX, imagem e binário: tipo_nao_aceito', () => {
    expect(motivo(() => detectarTipo(zipDeTeste({ 'a.txt': 'x' })))).toBe('tipo_nao_aceito');

    expect(motivo(() => detectarTipo(Buffer.from('89504e470d0a1a0a00', 'hex')))).toBe(
      'tipo_nao_aceito',
    );

    expect(motivo(() => detectarTipo(Buffer.from([1, DOIS, TRES, 0, QUATRO])))).toBe(
      'tipo_nao_aceito',
    );
  });
});

describe('sanearNome', () => {
  it('tira caminho, controle e caracteres proibidos; mantém acento', () => {
    expect(sanearNome('C:\\docs\\..\\Tabela\u0000 de <preços>.pdf', 'pdf')).toBe(
      'Tabela de preços.pdf',
    );

    expect(sanearNome('../../etc/passwd', 'txt')).toBe('passwd.txt');
  });

  it('sem nome ou só pontos: documento.<ext>', () => {
    expect(sanearNome(undefined, 'docx')).toBe('documento.docx');
    expect(sanearNome('...', 'txt')).toBe('documento.txt');
  });

  it('extensão de outro tipo de documento: extensao_nao_bate', () => {
    expect(motivo(() => sanearNome('manual.pdf', 'docx'))).toBe('extensao_nao_bate');
  });

  it('extensão desconhecida fica no nome e ganha a do tipo; corta em 200', () => {
    expect(sanearNome('notas.md', 'txt')).toBe('notas.md.txt');

    const longo = sanearNome(`${'a'.repeat(TREZENTOS)}.pdf`, 'pdf');

    expect(longo).toHaveLength(DUZENTOS);
    expect(longo.endsWith('.pdf')).toBe(true);
  });
});
