/* eslint-disable no-magic-numbers -- casos de teste usam tamanhos e contagens literais */
import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { LIMITES_DOS_ARQUIVOS_ENVIAVEIS as LIMITES } from './constants.js';
import {
  detectarTipoDoArquivo,
  limparTexto,
  nomeDeExibicao,
  nomeParaOEnvio,
  quandoEnviarValido,
  tagsValidas,
} from './deteccao.js';
import {
  html,
  jpeg,
  linuxElf,
  mp3,
  ogg,
  pdf,
  png,
  script,
  texto,
  windowsExe,
} from './testing/amostras.js';

const motivoDe = (funcao) => {
  try {
    funcao();
  } catch (erro) {
    return erro.details?.motivo;
  }

  return null;
};

describe('detectarTipoDoArquivo: o tipo vem dos bytes', () => {
  it.each([
    ['pdf', pdf(), 'cardapio.pdf', 'application/pdf', 'documento'],
    ['jpeg', jpeg(), 'foto.JPG', 'image/jpeg', 'imagem'],
    ['png', png(), 'foto.png', 'image/png', 'imagem'],
    ['mp3', mp3(), 'audio.mp3', 'audio/mpeg', 'audio'],
    ['ogg', ogg(), 'audio.ogg', 'audio/ogg', 'audio'],
  ])('%s', (_nome, conteudo, nomeOriginal, mime, tipo) => {
    expect(detectarTipoDoArquivo(conteudo, nomeOriginal)).toMatchObject({ mime, tipo });
  });

  it('sem extensão no nome, vale a assinatura', () => {
    expect(detectarTipoDoArquivo(pdf(), 'cardapio')).toMatchObject({ mime: 'application/pdf' });
    expect(detectarTipoDoArquivo(pdf(), undefined)).toMatchObject({ mime: 'application/pdf' });
  });

  it('conteúdo PNG com nome .pdf: a extensão não bate', () => {
    expect(motivoDe(() => detectarTipoDoArquivo(png(), 'cardapio.pdf'))).toBe('extensao_nao_bate');
  });

  it('texto puro, mesmo chamado .pdf: tipo não aceito', () => {
    expect(motivoDe(() => detectarTipoDoArquivo(texto(), 'cardapio.pdf'))).toBe('tipo_nao_aceito');
  });

  it('vazio: sem conteúdo', () => {
    expect(motivoDe(() => detectarTipoDoArquivo(Buffer.alloc(0), 'a.pdf'))).toBe('sem_conteudo');
  });

  it.each([
    ['Windows (MZ)', windowsExe(), 'cardapio.pdf'],
    ['Linux (ELF)', linuxElf(), 'foto.png'],
    ['script (#!)', script(), 'leia-me'],
    ['HTML com script', html(), 'pagina'],
    ['nome .exe, mesmo com bytes de PDF', pdf(), 'instalador.exe'],
    ['nome .sh', pdf(), 'rodar.sh'],
  ])('executável ou script recusado: %s', (_nome, conteudo, nomeOriginal) => {
    expect(motivoDe(() => detectarTipoDoArquivo(conteudo, nomeOriginal))).toBe(
      'executavel_recusado',
    );
  });

  it('o teto é por tipo: imagem acima de 5 MB cai, PDF do mesmo tamanho passa', () => {
    const seisMb = 6 * 1024 * 1024;

    expect(motivoDe(() => detectarTipoDoArquivo(png(seisMb), 'foto.png'))).toBe('acima_do_limite');
    expect(detectarTipoDoArquivo(pdf(seisMb), 'tabela.pdf').tipo).toBe('documento');

    expect(
      motivoDe(() =>
        detectarTipoDoArquivo(pdf(LIMITES.TAMANHO_POR_TIPO_BYTES.documento + 1), 'g.pdf'),
      ),
    ).toBe('acima_do_limite');
  });
});

describe('textos', () => {
  it('limparTexto tira controle, inversão de direção, < e >, e colapsa espaços', () => {
    expect(limparTexto('  a\u0000b‮c  <b>x</b>\n\n y ', 100)).toBe('a b c b x /b y');
    expect(limparTexto('x'.repeat(500), 10)).toHaveLength(10);
  });

  it('nome de exibição: o digitado, ou o do arquivo sem caminho e extensão', () => {
    expect(nomeDeExibicao('  Cardápio de verão ', 'x.pdf')).toBe('Cardápio de verão');
    expect(nomeDeExibicao('', '../../etc/Tabela de preços.pdf')).toBe('Tabela de preços');
    expect(() => nomeDeExibicao('', '')).toThrow();
  });

  it('nome para o WhatsApp leva a extensão do tipo, uma vez só', () => {
    expect(nomeParaOEnvio('Cardápio', 'application/pdf')).toBe('Cardápio.pdf');
    expect(nomeParaOEnvio('Cardápio.pdf', 'application/pdf')).toBe('Cardápio.pdf');
  });

  it('"quando enviar" é obrigatório e sai limpo', () => {
    expect(() => quandoEnviarValido('  ')).toThrow();
    expect(quandoEnviarValido(' cardápio completo <script> ')).toBe('cardápio completo script');
  });

  it('tags: minúsculas, sem repetição, até 10', () => {
    expect(tagsValidas('Pratos, pratos , Bebidas')).toEqual(['pratos', 'bebidas']);
    expect(tagsValidas(undefined)).toEqual([]);
    expect(() => tagsValidas(Array.from({ length: 11 }, (_, i) => `t${i}`))).toThrow();
  });
});
