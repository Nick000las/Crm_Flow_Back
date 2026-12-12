/* eslint-disable no-magic-numbers -- casos de conta: centavos e percentuais literais, para a tabela ser lida como a regra */
import { describe, expect, it } from 'vitest';

import {
  descontoCabeNoTeto,
  descontosEmCascataCabemNoTeto,
  percentualEfetivoEmCascata,
  percentualParaCentesimos,
  tetoDefinido,
  tetoDoProduto,
} from './teto-de-desconto.js';

describe('teto de desconto (conta compartilhada S2-A10 e S2-D02)', () => {
  it('percentual em centésimos: até 2 casas, de 0 a 100', () => {
    expect(percentualParaCentesimos(10.25)).toBe(1025);
    expect(percentualParaCentesimos(10.1)).toBe(1010);
    expect(percentualParaCentesimos(0)).toBe(0);
    expect(percentualParaCentesimos(100)).toBe(10_000);
    expect(percentualParaCentesimos(10.125)).toBeNull();
    expect(percentualParaCentesimos(-1)).toBeNull();
    expect(percentualParaCentesimos(100.01)).toBeNull();
    expect(percentualParaCentesimos('10')).toBeNull();
    expect(percentualParaCentesimos(Number.NaN)).toBeNull();
  });

  it('o teto do produto vale no lugar do geral; sem nenhum, null', () => {
    const teto = { percentualMaximo: 10, porProduto: [{ produtoId: 'p1', percentualMaximo: 25 }] };

    expect(tetoDoProduto(teto, 'p1')).toBe(25);
    expect(tetoDoProduto(teto, 'p2')).toBe(10);
    expect(tetoDoProduto(teto, null)).toBe(10);
    expect(tetoDoProduto({ percentualMaximo: null }, 'p1')).toBeNull();
    expect(tetoDefinido({ percentualMaximo: null, porProduto: [] })).toBe(false);

    expect(
      tetoDefinido({
        percentualMaximo: null,
        porProduto: [{ produtoId: 'p', percentualMaximo: 1 }],
      }),
    ).toBe(true);

    expect(tetoDefinido(null)).toBe(false);
  });

  it('desconto em centavos contra o teto, sem arredondar; sem teto só zero passa', () => {
    expect(
      descontoCabeNoTeto({ descontoCentavos: 1000, cheioCentavos: 10_000, tetoPercentual: 10 }),
    ).toBe(true);

    expect(
      descontoCabeNoTeto({ descontoCentavos: 1001, cheioCentavos: 10_000, tetoPercentual: 10 }),
    ).toBe(false);

    expect(
      descontoCabeNoTeto({ descontoCentavos: 0, cheioCentavos: 10_000, tetoPercentual: null }),
    ).toBe(true);

    expect(
      descontoCabeNoTeto({ descontoCentavos: 1, cheioCentavos: 10_000, tetoPercentual: null }),
    ).toBe(false);
  });

  it('descontos em cascata: o efetivo é 1 − Π(1 − d), conferido em inteiros', () => {
    // 10 % e depois 5 % = 14,5 % efetivo.
    expect(descontosEmCascataCabemNoTeto([1000, 500], 14.5)).toBe(true);
    expect(descontosEmCascataCabemNoTeto([1000, 500], 14.49)).toBe(false);
    expect(descontosEmCascataCabemNoTeto([1000, 0], 10)).toBe(true);
    expect(descontosEmCascataCabemNoTeto([0, 0], null)).toBe(true);
    expect(descontosEmCascataCabemNoTeto([0, 1], null)).toBe(false);
    expect(descontosEmCascataCabemNoTeto([], 0)).toBe(true);
    expect(percentualEfetivoEmCascata([1000, 500])).toBe(14.5);
    // 10,25 % e 3,33 %: 13,2370... arredonda para cima na mensagem.
    expect(percentualEfetivoEmCascata([1025, 333])).toBe(13.24);
  });
});
