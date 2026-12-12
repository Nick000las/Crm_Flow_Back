import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { LIMITES_DOS_DOCUMENTOS, MOTIVOS_DE_ERRO } from './constants.js';
import { extrairTexto } from './extracao/index.js';
import { docxDeTeste, pdfCifrado, pdfDeTeste, zipDeTeste } from './testing/amostras.js';

const QUARENTA = 40;
const TRES = 3;

/** @param {Promise<unknown>} promessa @param {string} motivo */
const falhaCom = (promessa, motivo) =>
  expect(promessa).rejects.toMatchObject({ name: 'ErroDeExtracao', motivo });

describe('TXT', () => {
  it('UTF-8 com BOM e quebras do Windows: um bloco, sem BOM nem \\r', async () => {
    const conteudo = Buffer.concat([
      Buffer.from('efbbbf', 'hex'),
      Buffer.from('Preço: R$ 10\r\n\r\nPrazo: 2 dias'),
    ]);
    const { blocos, paginas } = await extrairTexto({ tipo: 'txt', conteudo });

    expect(paginas).toBeNull();
    expect(blocos).toEqual([{ texto: 'Preço: R$ 10\n\nPrazo: 2 dias', pagina: null }]);
  });

  it('Windows-1252 (não é UTF-8) vira texto certo', async () => {
    const conteudo = Buffer.from('507265e76f', 'hex');

    expect((await extrairTexto({ tipo: 'txt', conteudo })).blocos[0].texto).toBe('Preço');
  });

  it('UTF-16 com BOM é decodificado', async () => {
    const conteudo = Buffer.concat([Buffer.from('fffe', 'hex'), Buffer.from('Olá', 'utf16le')]);

    expect((await extrairTexto({ tipo: 'txt', conteudo })).blocos[0].texto).toBe('Olá');
  });

  it('tira caracteres invisíveis e de controle', async () => {
    const conteudo = Buffer.from('a​b‮c\u0007d');

    expect((await extrairTexto({ tipo: 'txt', conteudo })).blocos[0].texto).toBe('abcd');
  });

  it('byte nulo (binário): arquivo_corrompido', async () => {
    await falhaCom(
      extrairTexto({ tipo: 'txt', conteudo: Buffer.from('a\u0000b') }),
      MOTIVOS_DE_ERRO.ARQUIVO_CORROMPIDO,
    );
  });

  it('só espaços: sem_texto', async () => {
    await falhaCom(
      extrairTexto({ tipo: 'txt', conteudo: Buffer.from(' \n\t ') }),
      MOTIVOS_DE_ERRO.SEM_TEXTO,
    );
  });

  it('texto acima do limite de caracteres: muito_grande', async () => {
    const conteudo = Buffer.alloc(LIMITES_DOS_DOCUMENTOS.CARACTERES_MAXIMOS + 1, 'a');

    await falhaCom(extrairTexto({ tipo: 'txt', conteudo }), MOTIVOS_DE_ERRO.MUITO_GRANDE);
  });
});

describe('DOCX', () => {
  it('um bloco por parágrafo, com entidades decodificadas e sem as marcas de tabulação do estilo', async () => {
    const conteudo = docxDeTeste(['Preços &amp; prazos', 'Linha &#x41;&#66;', '']);
    const { blocos } = await extrairTexto({ tipo: 'docx', conteudo });

    expect(blocos).toEqual([
      { texto: 'Preços & prazos', pagina: null },
      { texto: 'Linha AB', pagina: null },
    ]);
  });

  it('ZIP sem word/document.xml: arquivo_corrompido', async () => {
    await falhaCom(
      extrairTexto({ tipo: 'docx', conteudo: zipDeTeste({ 'a.txt': 'x' }) }),
      MOTIVOS_DE_ERRO.ARQUIVO_CORROMPIDO,
    );
  });

  it('ZIP truncado: arquivo_corrompido, sem lançar outro erro', async () => {
    const conteudo = docxDeTeste(['texto']).subarray(0, QUARENTA);

    await falhaCom(extrairTexto({ tipo: 'docx', conteudo }), MOTIVOS_DE_ERRO.ARQUIVO_CORROMPIDO);
  });

  it('entrada cifrada: protegido_por_senha', async () => {
    await falhaCom(
      extrairTexto({ tipo: 'docx', conteudo: docxDeTeste(['x'], { cifrado: true }) }),
      MOTIVOS_DE_ERRO.PROTEGIDO_POR_SENHA,
    );
  });

  it('ZIP-bomba (tamanho descomprimido acima do teto): muito_grande, sem descomprimir', async () => {
    const conteudo = zipDeTeste(
      { 'word/document.xml': '<w:p/>' },
      { descomprimidoDeclarado: LIMITES_DOS_DOCUMENTOS.DESCOMPRIMIDO_MAXIMO_BYTES + 1 },
    );

    await falhaCom(extrairTexto({ tipo: 'docx', conteudo }), MOTIVOS_DE_ERRO.MUITO_GRANDE);
  });

  it('ZIP-bomba que mente o tamanho: o teto do inflate corta (muito_grande)', async () => {
    const conteudo = zipDeTeste(
      { 'word/document.xml': Buffer.alloc(LIMITES_DOS_DOCUMENTOS.DESCOMPRIMIDO_MAXIMO_BYTES + 1) },
      { descomprimidoDeclarado: 1 },
    );

    await falhaCom(extrairTexto({ tipo: 'docx', conteudo }), MOTIVOS_DE_ERRO.MUITO_GRANDE);
  });
});

describe('PDF', () => {
  it('um bloco por página com texto, com o número da página', async () => {
    const conteudo = pdfDeTeste(['Tabela de precos', '', 'Prazo de entrega\nem dois dias']);
    const { blocos, paginas } = await extrairTexto({ tipo: 'pdf', conteudo });

    expect(paginas).toBe(TRES);
    expect(blocos.map(({ pagina }) => pagina)).toEqual([1, TRES]);
    expect(blocos[0].texto).toContain('Tabela de precos');
    expect(blocos[1].texto).toContain('Prazo de entrega');
    expect(blocos[1].texto).toContain('em dois dias');
  });

  it('corrompido: arquivo_corrompido', async () => {
    await falhaCom(
      extrairTexto({ tipo: 'pdf', conteudo: Buffer.from('%PDF-1.4 lixo lixo lixo') }),
      MOTIVOS_DE_ERRO.ARQUIVO_CORROMPIDO,
    );
  });

  it('protegido por senha: protegido_por_senha', async () => {
    await falhaCom(
      extrairTexto({ tipo: 'pdf', conteudo: pdfCifrado() }),
      MOTIVOS_DE_ERRO.PROTEGIDO_POR_SENHA,
    );
  });

  it('páginas acima do limite: muito_grande', async () => {
    const paginas = Array.from({ length: LIMITES_DOS_DOCUMENTOS.PAGINAS_MAXIMAS + 1 }, () => 'x');

    await falhaCom(
      extrairTexto({ tipo: 'pdf', conteudo: pdfDeTeste(paginas) }),
      MOTIVOS_DE_ERRO.MUITO_GRANDE,
    );
  });

  it('sem texto (só página vazia): sem_texto', async () => {
    await falhaCom(
      extrairTexto({ tipo: 'pdf', conteudo: pdfDeTeste(['']) }),
      MOTIVOS_DE_ERRO.SEM_TEXTO,
    );
  });
});
