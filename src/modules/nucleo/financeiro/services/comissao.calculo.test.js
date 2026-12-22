/* eslint-disable no-magic-numbers -- valores calculados à mão, a partir das decisões do dono (21/12) */
import { describe, expect, it } from 'vitest';

import {
  comissaoDaBaixa,
  escolherRegra,
  mesmosLimites,
  previaDaComissao,
  vencimentoDaComissao,
} from './comissao.calculo.js';

const NO_DIA = { tipo: 'mesmo_dia' };
const percentual = (valor, extra = {}) => ({
  calculo: { tipo: 'percentual', percentual: valor, ...extra },
  vencimento: NO_DIA,
});
const fixo = (valorCentavos) => ({ calculo: { tipo: 'fixo', valorCentavos }, vencimento: NO_DIA });
const baixa = (valorCentavos, extra = {}) => ({
  valorCentavos,
  descontoCentavos: 0,
  forma: 'pix',
  ...extra,
});
const conta = (extra = {}) => ({ valorCentavos: 100_000, custoCentavos: 0, parcela: null, ...extra });

/** Aplica as baixas uma a uma, como o sistema faz, e devolve a comissão de cada uma. */
function emSequencia(regra, daConta, baixas, parte = 100) {
  return baixas.map((nova, indice) =>
    comissaoDaBaixa({ regra, conta: daConta, parte, anteriores: baixas.slice(0, indice), nova }),
  );
}

const soma = (valores) => valores.reduce((total, valor) => total + valor, 0);

describe('comissaoDaBaixa', () => {
  it.each([
    ['40% de R$ 1.000', percentual(40), conta(), [baixa(100_000)], 100, [40_000]],
    ['metade paga, metade da comissão', percentual(40), conta(), [baixa(50_000)], 100, [20_000]],
    ['partes 60/40: Ana', percentual(40), conta(), [baixa(100_000)], 60, [24_000]],
    ['partes 60/40: Bia', percentual(40), conta(), [baixa(100_000)], 40, [16_000]],
    [
      'custo de R$ 200 proporcional ao que foi pago',
      percentual(40, { abaterCusto: true }),
      conta({ custoCentavos: 20_000 }),
      [baixa(50_000), baixa(50_000)],
      100,
      [16_000, 16_000],
    ],
    [
      'o custo só é abatido se a regra pede',
      percentual(40),
      conta({ custoCentavos: 20_000 }),
      [baixa(100_000)],
      100,
      [40_000],
    ],
    [
      'desconto que quita: 900 - 200 = 700 de base',
      percentual(40, { abaterCusto: true }),
      conta({ custoCentavos: 20_000 }),
      [baixa(90_000, { descontoCentavos: 10_000 })],
      100,
      [28_000],
    ],
    [
      'taxa de crédito de 3%: base de R$ 970',
      percentual(10, { taxaCartao: { credito: 3, debito: 1.5 } }),
      conta(),
      [baixa(100_000, { forma: 'cartao_credito' })],
      100,
      [9700],
    ],
    [
      'taxa de débito de 1,5%: base de R$ 985',
      percentual(10, { taxaCartao: { credito: 3, debito: 1.5 } }),
      conta(),
      [baixa(100_000, { forma: 'cartao_debito' })],
      100,
      [9850],
    ],
    [
      'pix não desconta taxa',
      percentual(10, { taxaCartao: { credito: 3, debito: 1.5 } }),
      conta(),
      [baixa(100_000)],
      100,
      [10_000],
    ],
    ['fixo de R$ 50 proporcional', fixo(5000), conta(), [baixa(50_000), baixa(50_000)], 100, [2500, 2500]],
    [
      'fixo inteiro na quitação com desconto',
      fixo(5000),
      conta(),
      [baixa(90_000, { descontoCentavos: 10_000 })],
      100,
      [5000],
    ],
    [
      'fixo da venda dividido em 10 parcelas',
      fixo(5000),
      conta({ valorCentavos: 10_000, parcela: { ordem: 4, total: 10 } }),
      [baixa(10_000)],
      100,
      [500],
    ],
    [
      'a sobra do fixo dividido vai na primeira parcela, como no parcelamento',
      fixo(1000),
      conta({ valorCentavos: 10_000, parcela: { ordem: 1, total: 3 } }),
      [baixa(10_000)],
      100,
      [334],
    ],
    [
      'custo maior que o valor: comissão zero, nunca negativa',
      percentual(40, { abaterCusto: true }),
      conta({ custoCentavos: 150_000 }),
      [baixa(100_000)],
      100,
      [0],
    ],
    [
      'desconto que quita e derruba a base: a segunda baixa devolve parte da comissão da primeira',
      percentual(40, { abaterCusto: true }),
      conta({ custoCentavos: 40_000 }),
      [baixa(50_000), baixa(10_000, { descontoCentavos: 40_000 })],
      100,
      [12_000, -4000],
    ],
    [
      'só desconto não gera comissão percentual',
      percentual(40),
      conta(),
      [baixa(0, { descontoCentavos: 100_000 })],
      100,
      [0],
    ],
    ['percentual com centésimos (12,55% de R$ 1.000)', percentual(12.55), conta(), [baixa(100_000)], 100, [12_550]],
  ])('%s', (_nome, regra, daConta, baixas, parte, esperado) => {
    expect(emSequencia(regra, daConta, baixas, parte)).toEqual(esperado);
  });

  it('muitos pagamentos quebrados somam o mesmo que um pagamento só', () => {
    const daConta = conta({ valorCentavos: 10_000, custoCentavos: 333 });
    const regra = percentual(33.33, { abaterCusto: true });
    const partes = [1, 333, 1111, 2, 7777, 776];
    const deUmaVez = emSequencia(regra, daConta, [baixa(10_000)]);

    // (10.000 - 333) x 33,33% = 3.222,0111
    expect(deUmaVez).toEqual([3222]);
    expect(soma(emSequencia(regra, daConta, partes.map((valor) => baixa(valor))))).toBe(3222);
    expect(soma(partes)).toBe(10_000);
  });

  it('valores no teto não perdem precisão', () => {
    const teto = 100_000_000_000;
    const regra = percentual(33.33, { abaterCusto: true });

    // (100.000.000.000 - 1) x 33,33% = 33.329.999.999,67
    expect(
      emSequencia(regra, conta({ valorCentavos: teto, custoCentavos: 1 }), [baixa(teto)]),
    ).toEqual([33_330_000_000]);
  });
});

describe('escolherRegra', () => {
  const regra = (id, limites) => ({ id, dados: { limites, ...percentual(10) } });
  const alvo = { profissionalId: 'ana', especialidadeId: 'orto', convenioId: 'x', categoriaId: 'consulta' };
  const geral = regra('geral', {});
  const daCategoria = regra('categoria', { categoriaId: 'consulta' });
  const doConvenio = regra('convenio', { convenioId: 'x' });
  const daEspecialidade = regra('especialidade', { especialidadeId: 'orto' });
  const daAna = regra('ana', { profissionalId: 'ana' });
  const daBia = regra('bia', { profissionalId: 'bia', categoriaId: 'consulta' });

  it('pessoa > especialidade > convênio > categoria > geral', () => {
    const ordem = [daAna, daEspecialidade, doConvenio, daCategoria, geral];

    for (let inicio = 0; inicio < ordem.length; inicio += 1) {
      const restantes = [...ordem.slice(inicio)].reverse();

      expect(escolherRegra([daBia, ...restantes], alvo).id).toBe(ordem[inicio].id);
    }
  });

  it('a pessoa vence mesmo contra os outros três limites juntos', () => {
    const tres = regra('tres', { especialidadeId: 'orto', convenioId: 'x', categoriaId: 'consulta' });

    expect(escolherRegra([tres, daAna], alvo).id).toBe('ana');
  });

  it('regra que limita por algo que a conta não tem não vale', () => {
    expect(escolherRegra([doConvenio, daEspecialidade], { ...alvo, convenioId: null, especialidadeId: null })).toBeNull();
  });

  it('mesmosLimites: só quando todos os limites são iguais', () => {
    expect(mesmosLimites(daAna.dados, { limites: { profissionalId: 'ana', convenioId: null } })).toBe(true);
    expect(mesmosLimites(daAna.dados, daBia.dados)).toBe(false);
    expect(mesmosLimites(geral.dados, geral.dados)).toBe(true);
  });
});

describe('vencimentoDaComissao', () => {
  it.each([
    [{ tipo: 'mesmo_dia' }, '2026-12-21', '2026-12-21'],
    [{ tipo: 'dias_depois', dias: 15 }, '2026-12-21', '2027-01-05'],
    [{ tipo: 'dia_do_mes_seguinte', dia: 5 }, '2026-12-21', '2027-01-05'],
    [{ tipo: 'dia_do_mes_seguinte', dia: 31 }, '2027-01-31', '2027-02-28'],
  ])('%j a partir de %s → %s', (vencimento, dia, esperado) => {
    expect(vencimentoDaComissao(vencimento, dia)).toBe(esperado);
  });
});

describe('previaDaComissao', () => {
  const dados = {
    limites: { profissionalId: 'ana', categoriaId: 'consulta' },
    ...percentual(40, { abaterCusto: true, taxaCartao: { credito: 3, debito: 0 } }),
    vencimento: { tipo: 'dia_do_mes_seguinte', dia: 5 },
  };

  it('diz a regra em português, com os nomes, e um exemplo que o cálculo real repete', () => {
    const { texto, exemplo } = previaDaComissao(dados, {
      nomes: { ana: 'Ana Souza', consulta: 'Consultas' },
    });

    for (const trecho of ['Ana Souza', 'Consultas', '40%', 'custo', '3%', 'dia 5']) {
      expect(texto).toContain(trecho);
    }

    // (1.000 - 30 de taxa - 200 de custo) x 40% = 308
    expect(exemplo).toMatchObject({
      valorCentavos: 100_000,
      custoCentavos: 20_000,
      forma: 'cartao_credito',
      baseCentavos: 77_000,
      comissaoCentavos: 30_800,
    });

    expect(
      comissaoDaBaixa({
        regra: dados,
        conta: conta({ custoCentavos: exemplo.custoCentavos }),
        parte: 100,
        anteriores: [],
        nova: baixa(exemplo.valorCentavos, { forma: exemplo.forma }),
      }),
    ).toBe(exemplo.comissaoCentavos);
  });

  it('funciona sem contexto (conferência na partida)', () => {
    expect(previaDaComissao({ limites: {}, ...fixo(5000) }).exemplo.comissaoCentavos).toBe(5000);
  });
});
