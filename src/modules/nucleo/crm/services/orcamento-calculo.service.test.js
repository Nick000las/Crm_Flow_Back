/* eslint-disable no-magic-numbers -- casos de conta: centavos e percentuais literais, para a tabela ser lida como a regra */
import { describe, expect, it } from 'vitest';

import {
  calcularTotais,
  conferirTeto,
  dataDaColuna,
  descontoArredondado,
  situacaoEfetiva,
  somarDias,
} from './orcamento-calculo.service.js';

const item = (
  quantidade,
  precoUnitarioCentavos,
  descontoCentesimos = 0,
  catalogoItemId = null,
) => ({
  quantidade,
  precoUnitarioCentavos,
  descontoCentesimos,
  catalogoItemId,
});

describe('conta do orçamento (S2-D02)', () => {
  it('totais em centavos inteiros: bruto, desconto do item, desconto geral e total', () => {
    const totais = calcularTotais({
      itens: [item(2, 15_000, 1000), item(1, 9_990)],
      descontoGeralCentesimos: 500,
    });

    // Item 1: 30.000 − 10 % = 27.000. Item 2: 9.990. Soma 36.990; 5 % = 1.849,5 → 1.849.
    expect(totais.itens).toEqual([
      { brutoCentavos: 30_000, descontoCentavos: 3_000, totalCentavos: 27_000 },
      { brutoCentavos: 9_990, descontoCentavos: 0, totalCentavos: 9_990 },
    ]);

    expect(totais).toMatchObject({
      subtotalCentavos: 39_990,
      descontoItensCentavos: 3_000,
      somaDosItensCentavos: 36_990,
      descontoGeralCentavos: 1_849,
      descontoCentavos: 4_849,
      totalCentavos: 35_141,
    });
  });

  it('arredondamento: o desconto é sempre truncado no centavo (nunca passa do percentual)', () => {
    // 3 × R$ 0,33 = 99 centavos; 50 % = 49,5 → 49 (o total fica 50, não 49).
    expect(descontoArredondado(99, 5000)).toBe(49);
    // 33,33 % de R$ 1,00 = 33,33 centavos → 33.
    expect(descontoArredondado(100, 3333)).toBe(33);
    // 0,01 % de R$ 99,99 = 0,9999 centavo → 0.
    expect(descontoArredondado(9_999, 1)).toBe(0);

    expect(
      calcularTotais({ itens: [item(3, 33, 5000)], descontoGeralCentesimos: 0 }).totalCentavos,
    ).toBe(50);
  });

  it('valores grandes não perdem precisão (BigInt na multiplicação)', () => {
    const totais = calcularTotais({
      itens: [item(9999, 1_000_000_000, 3333)],
      descontoGeralCentesimos: 1,
    });
    const bruto = 9_999_000_000_000;
    const descontoItem = Number((BigInt(bruto) * 3333n) / 10_000n);

    expect(totais.itens[0]).toEqual({
      brutoCentavos: bruto,
      descontoCentavos: descontoItem,
      totalCentavos: bruto - descontoItem,
    });

    expect(Number.isSafeInteger(totais.totalCentavos)).toBe(true);
  });

  it('100 % de desconto zera o item; sem itens, tudo zero', () => {
    expect(
      calcularTotais({ itens: [item(1, 500, 10_000)], descontoGeralCentesimos: 0 }).totalCentavos,
    ).toBe(0);

    expect(calcularTotais({ itens: [], descontoGeralCentesimos: 1000 }).totalCentavos).toBe(0);
  });

  it('teto: por item vale o do produto ou o geral, combinando item e desconto geral', () => {
    const teto = { percentualMaximo: 10, porProduto: [{ produtoId: 'vip', percentualMaximo: 30 }] };
    const conferencia = conferirTeto(
      {
        itens: [item(1, 100, 1000), item(1, 100, 2500, 'vip'), item(1, 100, 0)],
        descontoGeralCentesimos: 100,
      },
      teto,
    );

    // Item 0: 10 % + 1 % = 10,9 % > 10 %. Item 1: 25 % + 1 % = 25,75 % <= 30 %. Item 2: 1 %.
    expect(conferencia.cabe).toBe(false);

    expect(conferencia.estouros).toEqual([
      { indice: 0, tetoPercentual: 10, descontoEfetivoPercentual: 10.9 },
    ]);

    expect(conferencia.semTeto).toBe(false);
  });

  it('teto: exatamente no limite passa; sem teto, qualquer desconto estoura', () => {
    const teto = { percentualMaximo: 10, porProduto: [] };

    expect(
      conferirTeto({ itens: [item(1, 100, 1000)], descontoGeralCentesimos: 0 }, teto).cabe,
    ).toBe(true);

    const semTeto = conferirTeto(
      { itens: [item(1, 100, 0), item(1, 100, 1)], descontoGeralCentesimos: 0 },
      { percentualMaximo: null, porProduto: [] },
    );

    expect(semTeto).toMatchObject({ cabe: false, semTeto: true, tetoPercentual: null });
    expect(semTeto.estouros.map((estouro) => estouro.indice)).toEqual([1]);

    expect(conferirTeto({ itens: [item(1, 100)], descontoGeralCentesimos: 0 }, null).cabe).toBe(
      true,
    );
  });

  it('validade: expira no dia seguinte ao da validade, só rascunho e enviado', () => {
    expect(situacaoEfetiva('enviado', '2026-12-11', '2026-12-12')).toBe('expirado');
    expect(situacaoEfetiva('rascunho', '2026-12-11', '2026-12-12')).toBe('expirado');
    expect(situacaoEfetiva('enviado', '2026-12-12', '2026-12-12')).toBe('enviado');
    expect(situacaoEfetiva('aceito', '2026-01-01', '2026-12-12')).toBe('aceito');
    expect(situacaoEfetiva('recusado', '2026-01-01', '2026-12-12')).toBe('recusado');
  });

  it('datas: soma de dias e coluna DATE', () => {
    expect(somarDias('2026-12-25', 15)).toBe('2027-01-09');
    expect(somarDias('2028-02-28', 1)).toBe('2028-02-29');
    expect(dataDaColuna(new Date('2026-12-31T00:00:00Z'))).toBe('2026-12-31');
    expect(dataDaColuna('2026-12-31')).toBe('2026-12-31');
  });
});
