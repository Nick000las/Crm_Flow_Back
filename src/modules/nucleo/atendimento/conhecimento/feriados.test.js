/* eslint-disable no-magic-numbers -- datas e horas de fixture */
import { describe, expect, it } from 'vitest';

import { ehDataValida, expandirFeriados, JANELA_DOS_FERIADOS } from './feriados.js';

describe('ehDataValida', () => {
  it.each([
    ['2026-12-25', true],
    ['2028-02-29', true],
    ['2026-02-29', false],
    ['2026-02-30', false],
    ['2026-13-01', false],
    ['26-12-25', false],
    [null, false],
  ])('%s → %s', (data, esperado) => {
    expect(ehDataValida(data)).toBe(esperado);
  });
});

describe('expandirFeriados', () => {
  it('fixo entra só se estiver na janela (de ontem a +366 dias)', () => {
    const feriados = [
      { data: '2026-12-24', nome: 'Ontem do limite', repetir: false },
      { data: '2026-12-05', nome: 'Ontem', repetir: false },
      { data: '2026-12-04', nome: 'Antes', repetir: false },
      { data: '2027-12-07', nome: 'Último dia', repetir: false },
      { data: '2027-12-08', nome: 'Fora', repetir: false },
    ];

    expect(expandirFeriados(feriados, '2026-12-06').map(({ data }) => data)).toEqual([
      '2026-12-05',
      '2026-12-24',
      '2027-12-07',
    ]);

    expect(JANELA_DOS_FERIADOS.DIAS_A_FRENTE).toBe(366);
  });

  it('repetição anual: a data cadastrada em outro ano cai no próximo 25/12 e no de hoje', () => {
    const saida = expandirFeriados(
      [{ data: '2019-12-25', nome: 'Natal', repetir: true }],
      '2026-12-06',
    );

    expect(saida).toEqual([{ data: '2026-12-25', nome: 'Natal' }]);
  });

  it('repetição anual pode gerar duas datas na janela e vira o ano', () => {
    const saida = expandirFeriados(
      [{ data: '2020-01-01', nome: 'Confraternização', repetir: true }],
      '2026-01-01',
    );

    // janela: 2025-12-31 a 2027-01-02
    expect(saida.map(({ data }) => data)).toEqual(['2026-01-01', '2027-01-01']);
  });

  it('29/02 repetido só existe em ano bissexto', () => {
    const feriados = [{ data: '2024-02-29', nome: 'Bissexto', repetir: true }];

    expect(expandirFeriados(feriados, '2026-12-06')).toEqual([]);

    expect(expandirFeriados(feriados, '2027-12-06')).toEqual([
      { data: '2028-02-29', nome: 'Bissexto' },
    ]);
  });

  it('fixo e repetição na mesma data: o nome do fixo vence; resultado ordenado', () => {
    const saida = expandirFeriados(
      [
        { data: '2026-12-25', nome: 'Natal da loja', repetir: false },
        { data: '2020-12-25', nome: 'Natal', repetir: true },
        { data: '2026-12-10', nome: 'Aniversário', repetir: false },
      ],
      '2026-12-06',
    );

    expect(saida).toEqual([
      { data: '2026-12-10', nome: 'Aniversário' },
      { data: '2026-12-25', nome: 'Natal da loja' },
    ]);
  });
});
