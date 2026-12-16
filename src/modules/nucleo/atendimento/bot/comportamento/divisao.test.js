/**
 * S2-G09 (RESP-07): a resposta longa vira duas ou três mensagens só entre parágrafos ou frases;
 * lista, preço e abreviação nunca se quebram; a folga do anti-loop e o teto do dia limitam as
 * partes; o intervalo entre elas tem piso e teto.
 */
import { describe, expect, it } from 'vitest';

import { DIVISAO } from './constants.js';
import { dividirResposta, intervaloAntesDaParte, partesQueCabem } from './divisao.js';

const ITENS = 12;
const MUITO_TEXTO = 5_000;
const PERTO = 4;
const AINDA_CABE = 3;
const LONGA_PERTO = 19;

const PARAGRAFO =
  'Este parágrafo tem bastante texto para passar do mínimo de uma parte e parecer uma mensagem real.';

describe('dividirResposta', () => {
  it('curta: sai inteira', () => {
    expect(dividirResposta('Oi! Tudo bem?')).toEqual(['Oi! Tudo bem?']);
  });

  it('vazia: nada', () => {
    expect(dividirResposta('  ')).toEqual([]);
  });

  it('longa em parágrafos: duas ou três partes, que juntas são o texto', () => {
    const texto = [PARAGRAFO, PARAGRAFO, PARAGRAFO, PARAGRAFO, PARAGRAFO].join('\n\n');
    const partes = dividirResposta(texto);

    expect(partes.length).toBeGreaterThanOrEqual(DIVISAO.MIN_PARTES);
    expect(partes.length).toBeLessThanOrEqual(DIVISAO.MAX_PARTES);
    expect(partes.join('\n\n')).toBe(texto);
    expect(partes.every((parte) => parte.length >= DIVISAO.MIN_POR_PARTE)).toBe(true);
  });

  it('nunca quebra uma lista nem separa a introdução dela', () => {
    const lista = [
      'Temos estes planos:',
      '- Básico: R$ 1.200,00 por mês, para até cinco pessoas',
      '- Profissional: R$ 2.450,90 por mês, com relatórios',
      '- Completo: R$ 3.999,99 por mês, com integrações',
    ].join('\n');
    const texto = `${PARAGRAFO}\n\n${lista}\n\n${PARAGRAFO}`;
    const partes = dividirResposta(texto);

    expect(partes.some((parte) => parte.includes(lista))).toBe(true);
    expect(partes.join('\n\n')).toBe(texto);
  });

  it('introdução em parágrafo próprio ("...:") gruda na lista', () => {
    const texto = `${PARAGRAFO}\n\nVeja as opções:\n\n1. Azul, R$ 99,90\n2. Verde, R$ 109,90\n\n${PARAGRAFO} ${PARAGRAFO}`;
    const partes = dividirResposta(texto);

    expect(partes.some((parte) => parte.includes('Veja as opções:\n\n1. Azul, R$ 99,90'))).toBe(
      true,
    );
  });

  it('frases: corta só no fim de frase; preço com ponto e abreviação ficam inteiros', () => {
    const texto = [
      'O Sr. João pediu o sofá de R$ 1.299,90 na semana passada e gostou muito do acabamento.',
      'O modelo tem 2.5 metros de largura e cabe na maioria das salas de estar.',
      'A Dra. Ana comprou o mesmo modelo e recomendou para os amigos do consultório dela.',
      'Se quiser, posso mandar as fotos do modelo montado na sala de um cliente.',
      'Também posso te mostrar as cores que temos hoje, com as fotos de cada uma delas.',
    ].join(' ');
    const partes = dividirResposta(texto);

    expect(partes.length).toBeGreaterThanOrEqual(DIVISAO.MIN_PARTES);
    expect(partes.join(' ')).toBe(texto);
    expect(partes.some((parte) => parte.includes('O Sr. João'))).toBe(true);
    expect(partes.some((parte) => parte.includes('R$ 1.299,90'))).toBe(true);
    expect(partes.some((parte) => parte.includes('A Dra. Ana'))).toBe(true);
    expect(partes.every((parte) => /[.!?]$/u.test(parte))).toBe(true);
  });

  it('sem ponto de corte (um bloco só): inteira', () => {
    const lista = Array.from({ length: ITENS }, (_, i) => `- Item ${i + 1}: R$ ${i + 1}0,00`).join(
      '\n',
    );

    expect(dividirResposta(lista)).toEqual([lista]);
  });

  it('maxPartes 1: inteira', () => {
    const texto = [PARAGRAFO, PARAGRAFO, PARAGRAFO, PARAGRAFO].join('\n\n');

    expect(dividirResposta(texto, { maxPartes: 1 })).toEqual([texto]);
  });
});

describe('partesQueCabem', () => {
  it('conversa sem mensagens do bot: até três', () => {
    expect(partesQueCabem({ curta: 0, longa: 0, dia: 0 })).toBe(DIVISAO.MAX_PARTES);
  });

  it('perto da metade do limite do anti-loop: não divide', () => {
    expect(partesQueCabem({ curta: PERTO, longa: PERTO, dia: PERTO })).toBe(1);

    expect(partesQueCabem({ curta: AINDA_CABE, longa: AINDA_CABE, dia: AINDA_CABE })).toBe(
      DIVISAO.MIN_PARTES,
    );

    expect(partesQueCabem({ curta: 0, longa: LONGA_PERTO, dia: LONGA_PERTO })).toBe(1);
  });

  it('teto do dia: não divide', () => {
    expect(partesQueCabem({ curta: 0, longa: 0, dia: DIVISAO.MAX_MENSAGENS_DO_BOT_NO_DIA })).toBe(
      1,
    );
  });
});

describe('intervaloAntesDaParte', () => {
  it('tem piso e teto', () => {
    expect(intervaloAntesDaParte('ok')).toBe(DIVISAO.INTERVALO_MIN_MS);
    expect(intervaloAntesDaParte('x'.repeat(MUITO_TEXTO))).toBe(DIVISAO.INTERVALO_MAX_MS);
  });
});
