import { describe, expect, it } from 'vitest';

import { agruparPerguntas, grupoMaisParecido, jaccard, termosDoAssunto } from './agrupamento.js';

const UM = 1;
const DOIS = 2;
const TRES = 3;
const QUATRO = 4;
const CINCO = 5;
const NOVE = 9;
const DOZE = 12;

describe('termosDoAssunto', () => {
  it.each([
    ['Vocês aceitam Pix?', ['aceita', 'pix']],
    ['voces aceita pix', ['aceita', 'pix']],
    ['Qual o horário de funcionamento no sábado?', ['horari', 'funcio', 'sabado']],
    ['', []],
    [null, []],
    ['oi tudo bem', []],
  ])('%j vira %j', (texto, esperado) => {
    expect(termosDoAssunto(texto)).toEqual(esperado);
  });

  it('não repete termo e guarda no máximo 12', () => {
    const texto = 'pix pix pix '.concat(
      'alfa bravo charlie delta eco foxtrot golf hotel india juliet kilo lima mike',
    );

    expect(termosDoAssunto(texto)).toHaveLength(DOZE);
    expect(new Set(termosDoAssunto(texto)).size).toBe(DOZE);
  });
});

describe('jaccard', () => {
  it.each([
    [['a', 'b'], ['a', 'b'], 1],
    [['a', 'b'], ['c', 'd'], 0],
    [['a', 'b'], ['b', 'c'], UM / TRES],
    [['a'], [], 0],
    [[], [], 0],
  ])('%j com %j = %d', (a, b, esperado) => {
    expect(jaccard(a, b)).toBeCloseTo(esperado);
  });
});

describe('agruparPerguntas (tabela)', () => {
  it.each([
    [
      'variações da mesma pergunta viram um grupo só',
      ['Vocês aceitam Pix?', 'aceita pix?', 'Aceitam pix', 'voces aceitam PIX ?'],
      [QUATRO],
    ],
    [
      'assuntos diferentes ficam separados',
      ['Vocês aceitam Pix?', 'Tem estacionamento no local?', 'Qual o prazo de entrega?'],
      [UM, UM, UM],
    ],
    [
      'o grupo maior vem primeiro',
      [
        'Tem estacionamento?',
        'Vocês aceitam Pix?',
        'aceita pix',
        'Aceitam pix?',
        'tem estacionamento',
      ],
      [TRES, DOIS],
    ],
    ['só saudação e polidez não forma grupo', ['oi', 'bom dia', 'obrigado'], []],
    [
      'uma palavra a mais ainda é o mesmo assunto',
      ['aceitam pix', 'aceitam pix parcelado'],
      [DOIS],
    ],
    ['assunto parecido mas diferente não une', ['entrega de bolo', 'entrega de pizza'], [UM, UM]],
  ])('%s', (_caso, perguntas, totais) => {
    expect(agruparPerguntas(perguntas).map((grupo) => grupo.total)).toEqual(totais);
  });

  it('é determinístico: a mesma lista dá o mesmo resultado', () => {
    const perguntas = ['aceita pix', 'tem vaga', 'aceitam pix?', 'vaga disponível'];

    expect(agruparPerguntas(perguntas)).toEqual(agruparPerguntas(perguntas));
  });

  it('a primeira pergunta do grupo é a representativa', () => {
    const [grupo] = agruparPerguntas(['Aceita Pix?', 'aceitam pix']);

    expect(grupo.pergunta).toBe('Aceita Pix?');
  });
});

describe('grupoMaisParecido', () => {
  const grupos = [
    { id: 'a', termos: ['aceita', 'pix'], total: 1 },
    { id: 'b', termos: ['aceita', 'pix'], total: CINCO },
    { id: 'c', termos: ['vaga'], total: NOVE },
  ];

  it('empate: o de mais ocorrências', () => {
    expect(grupoMaisParecido(['aceita', 'pix'], grupos)?.id).toBe('b');
  });

  it('abaixo do limiar: nenhum', () => {
    expect(grupoMaisParecido(['entrega', 'sabado'], grupos)).toBeNull();
  });

  it('sem grupos: nenhum', () => {
    expect(grupoMaisParecido(['pix'], [])).toBeNull();
  });
});
