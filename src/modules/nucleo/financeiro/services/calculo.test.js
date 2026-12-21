/* eslint-disable no-magic-numbers -- datas, centavos e ordens de fixture */
import { describe, expect, it } from 'vitest';

import {
  dividirParcelas,
  ocorrenciasAGerar,
  primeiroVencimentoDaRecorrencia,
  situacaoDoLancamento,
  vencimentoDaOcorrencia,
} from './calculo.js';

/**
 * M7.1: a matemática do financeiro, sem banco. Centavos inteiros sempre; a
 * sobra da divisão vai na primeira parcela; mês curto cai no último dia.
 */

describe('primeiroVencimentoDaRecorrencia (decisão de 20/12)', () => {
  it('no máximo 1 mês antes de hoje; o mês curto cai no último dia', () => {
    expect(primeiroVencimentoDaRecorrencia('2027-01-15')).toBe('2026-12-15');
    expect(primeiroVencimentoDaRecorrencia('2027-03-31')).toBe('2027-02-28');
    expect(primeiroVencimentoDaRecorrencia('2028-03-31')).toBe('2028-02-29');
  });
});

describe('dividirParcelas', () => {
  it('a sobra de centavos fica na primeira parcela', () => {
    expect(dividirParcelas(10_000, 3)).toEqual([3334, 3333, 3333]);
    expect(dividirParcelas(120_000, 12)).toEqual(Array(12).fill(10_000));
    expect(dividirParcelas(5, 3)).toEqual([3, 1, 1]);
  });

  it('a soma bate com o total', () => {
    const parcelas = dividirParcelas(99_999, 7);

    expect(parcelas.reduce((soma, valor) => soma + valor, 0)).toBe(99_999);
    expect(parcelas.every(Number.isInteger)).toBe(true);
  });
});

describe('vencimentoDaOcorrencia', () => {
  const serie = (frequencia, ancora, ancoraOrdem = 1) => ({ frequencia, ancora, ancoraOrdem });

  it('mensal: mês curto cai no último dia, e o dia original volta depois', () => {
    const s = serie('mensal', '2027-01-31');

    expect(vencimentoDaOcorrencia(s, 1)).toBe('2027-01-31');
    expect(vencimentoDaOcorrencia(s, 2)).toBe('2027-02-28');
    expect(vencimentoDaOcorrencia(s, 3)).toBe('2027-03-31');
    expect(vencimentoDaOcorrencia(s, 4)).toBe('2027-04-30');
    expect(vencimentoDaOcorrencia(s, 13)).toBe('2028-01-31');
    expect(vencimentoDaOcorrencia(serie('mensal', '2028-01-31'), 2)).toBe('2028-02-29');
  });

  it('semanal, quinzenal e anual', () => {
    expect(vencimentoDaOcorrencia(serie('semanal', '2027-12-28'), 2)).toBe('2028-01-04');
    expect(vencimentoDaOcorrencia(serie('quinzenal', '2027-02-20'), 2)).toBe('2027-03-06');
    expect(vencimentoDaOcorrencia(serie('anual', '2028-02-29'), 2)).toBe('2029-02-28');
    expect(vencimentoDaOcorrencia(serie('anual', '2028-02-29'), 5)).toBe('2032-02-29');
  });

  it('conta a partir da âncora movida (editar "esta e as próximas")', () => {
    const s = serie('mensal', '2027-05-10', 4);

    expect(vencimentoDaOcorrencia(s, 4)).toBe('2027-05-10');
    expect(vencimentoDaOcorrencia(s, 6)).toBe('2027-07-10');
  });
});

describe('ocorrenciasAGerar', () => {
  const base = { frequencia: 'mensal', ancora: '2027-01-10', ancoraOrdem: 1 };

  it('na criação, gera as 12 próximas', () => {
    const geradas = ocorrenciasAGerar(base, { ultimaOrdem: 0, futuras: 0, hoje: '2027-01-01' });

    expect(geradas).toHaveLength(12);
    expect(geradas[0]).toEqual({ ordem: 1, vencimento: '2027-01-10' });
    expect(geradas[11]).toEqual({ ordem: 12, vencimento: '2027-12-10' });
  });

  it('completa até 12 futuras, contando as que já existem', () => {
    const geradas = ocorrenciasAGerar(base, { ultimaOrdem: 12, futuras: 10, hoje: '2027-03-01' });

    expect(geradas).toEqual([
      { ordem: 13, vencimento: '2028-01-10' },
      { ordem: 14, vencimento: '2028-02-10' },
    ]);
  });

  it('com 12 futuras, não gera nada (idempotente)', () => {
    expect(ocorrenciasAGerar(base, { ultimaOrdem: 14, futuras: 12, hoje: '2027-03-01' })).toEqual(
      [],
    );
  });

  it('para no término, inclusive', () => {
    const geradas = ocorrenciasAGerar(
      { ...base, termino: '2027-03-10' },
      { ultimaOrdem: 0, futuras: 0, hoje: '2027-01-01' },
    );

    expect(geradas.map((item) => item.vencimento)).toEqual([
      '2027-01-10',
      '2027-02-10',
      '2027-03-10',
    ]);
  });

  it('para na série encerrada (excluir "esta e as próximas")', () => {
    expect(
      ocorrenciasAGerar(
        { ...base, encerradaAposOrdem: 5 },
        { ultimaOrdem: 5, futuras: 2, hoje: '2027-01-01' },
      ),
    ).toEqual([]);
  });

  it('parcelamento gera só até o total de parcelas', () => {
    const geradas = ocorrenciasAGerar(
      { ...base, totalParcelas: 3 },
      { ultimaOrdem: 0, futuras: 0, hoje: '2027-01-01' },
    );

    expect(geradas).toHaveLength(3);
  });
});

describe('situacaoDoLancamento', () => {
  const lancamento = (abatido, vencimento = '2027-05-10') => ({
    valorCentavos: 10_000,
    abatidoCentavos: abatido,
    vencimento,
  });

  it('aberto, parcial, quitado e atrasado', () => {
    expect(situacaoDoLancamento(lancamento(0), '2027-05-01')).toEqual({
      status: 'aberto',
      saldoCentavos: 10_000,
      atrasado: false,
    });

    expect(situacaoDoLancamento(lancamento(4000), '2027-05-11')).toEqual({
      status: 'parcial',
      saldoCentavos: 6000,
      atrasado: true,
    });

    expect(situacaoDoLancamento(lancamento(10_000), '2027-06-01')).toEqual({
      status: 'quitado',
      saldoCentavos: 0,
      atrasado: false,
    });
  });

  it('vence hoje não é atrasado', () => {
    expect(situacaoDoLancamento(lancamento(0), '2027-05-10').atrasado).toBe(false);
  });
});
