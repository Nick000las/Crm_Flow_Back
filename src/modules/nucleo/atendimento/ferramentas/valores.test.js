import { describe, expect, it } from 'vitest';

import { CODIGOS_DA_FERRAMENTA as C } from './constants.js';
import { ErroDeFerramenta } from './erros.js';
import {
  conferirValores,
  percentualEmCentesimos,
  reaisParaCentavos,
  tetoDoProduto,
  validarDesconto,
  validarValorEmCentavos,
} from './valores.js';

// Números dos casos (no-magic-numbers).
const VALOR_10 = 10;
const VALOR_100 = 100;
const VALOR_1000 = 1000;
const VALOR_101 = 101;
const VALOR_1010 = 1010;
const VALOR_1025 = 1025;
const VALOR_10_01 = 10.01;
const VALOR_10_1 = 10.1;
const VALOR_10_123 = 10.123;
const VALOR_10_25 = 10.25;
const VALOR_10_5 = 10.5;
const VALOR_12_000 = 12_000;
const VALOR_1E12 = 1e12;
const VALOR_1_000_000_001 = 1_000_000_001;
const VALOR_20 = 20;
const VALOR_30 = 30;
const VALOR_5 = 5;
const VALOR_9990 = 9990;
const VALOR_99_9 = 99.9;
const VALOR_MENOS_10 = -10;
const VALOR_MENOS_42 = -42;

/**
 * S2-A10 (VEN-08): o helper de validação de valores do motor. Nenhum valor que o modelo proponha
 * passa sem conferência em código: negativo, zero indevido, moeda errada, fração de centavo,
 * valor absurdo e desconto acima do teto são recusados com erro tipado (só o caminho do campo).
 */

const PRODUTO = '00000000-0000-4000-8000-00000000aa01';
const OUTRO = '00000000-0000-4000-8000-00000000aa02';
const CEM = 10_000;
const NOVENTA = 9_000;
const OITENTA = 8_000;
const TETO = {
  percentualMaximo: VALOR_10,
  porProduto: [{ produtoId: PRODUTO, percentualMaximo: VALOR_20 }],
};

/** O código do erro tipado que `fn` lança. @param {() => unknown} fn */
function codigoDe(fn) {
  try {
    fn();
  } catch (erro) {
    expect(erro).toBeInstanceOf(ErroDeFerramenta);

    return /** @type {ErroDeFerramenta} */ (erro).codigo;
  }

  return null;
}

const desconto = (extra) => ({
  tipo: 'desconto',
  campo: 'desconto',
  precoCheioCentavos: CEM,
  ...extra,
});

describe('validarValorEmCentavos', () => {
  it.each([
    ['negativo', -1],
    ['fração de centavo', VALOR_10_5],
    ['texto', '100'],
    ['NaN', Number.NaN],
    ['infinito', Number.POSITIVE_INFINITY],
    ['absurdo (acima de R$ 10 mi)', VALOR_1_000_000_001],
  ])('recusa %s', (_nome, valor) => {
    expect(codigoDe(() => validarValorEmCentavos(valor, { campo: 'valor' }))).toBe(
      C.VALOR_INVALIDO,
    );
  });

  it('zero só quando permitido', () => {
    expect(codigoDe(() => validarValorEmCentavos(0, { campo: 'valor' }))).toBe(C.VALOR_INVALIDO);
    expect(validarValorEmCentavos(0, { campo: 'valor', permiteZero: true })).toBe(0);
  });

  it('moeda errada é recusada; BRL ou ausente passam', () => {
    expect(codigoDe(() => validarValorEmCentavos(CEM, { campo: 'v', moeda: 'USD' }))).toBe(
      C.VALOR_INVALIDO,
    );

    expect(validarValorEmCentavos(CEM, { campo: 'v', moeda: 'BRL' })).toBe(CEM);
    expect(validarValorEmCentavos(CEM, { campo: 'v' })).toBe(CEM);
  });

  it('o erro traz só o caminho do campo, nunca o valor', () => {
    try {
      validarValorEmCentavos(VALOR_MENOS_42, { campo: 'itens.0.preco' });
    } catch (erro) {
      expect(erro.campos).toEqual(['itens.0.preco']);
      expect(erro.message).not.toContain('42');
    }
  });
});

describe('reaisParaCentavos e percentual', () => {
  it('lê 99,90 / 99.9 / 120 e recusa mais de 2 casas (arredondamento absurdo)', () => {
    expect(reaisParaCentavos('99,90', { campo: 'v' })).toBe(VALOR_9990);
    expect(reaisParaCentavos(VALOR_99_9, { campo: 'v' })).toBe(VALOR_9990);
    expect(reaisParaCentavos('120', { campo: 'v' })).toBe(VALOR_12_000);
    expect(codigoDe(() => reaisParaCentavos('99,999', { campo: 'v' }))).toBe(C.VALOR_INVALIDO);
    expect(codigoDe(() => reaisParaCentavos('-5', { campo: 'v' }))).toBe(C.VALOR_INVALIDO);
  });

  it('percentual de 0 a 100 com até 2 casas', () => {
    expect(percentualEmCentesimos(VALOR_10_25, 'p')).toBe(VALOR_1025);
    expect(percentualEmCentesimos(VALOR_10_1, 'p')).toBe(VALOR_1010);
    expect(codigoDe(() => percentualEmCentesimos(VALOR_10_123, 'p'))).toBe(C.VALOR_INVALIDO);
    expect(codigoDe(() => percentualEmCentesimos(-1, 'p'))).toBe(C.VALOR_INVALIDO);
    expect(codigoDe(() => percentualEmCentesimos(VALOR_101, 'p'))).toBe(C.VALOR_INVALIDO);
  });
});

describe('teto do produto', () => {
  it('o do produto vale no lugar do geral; sem nenhum, null', () => {
    expect(tetoDoProduto(TETO, PRODUTO)).toBe(VALOR_20);
    expect(tetoDoProduto(TETO, OUTRO)).toBe(VALOR_10);
    expect(tetoDoProduto({ percentualMaximo: null }, OUTRO)).toBeNull();
    expect(tetoDoProduto(null, null)).toBeNull();
  });
});

describe('validarDesconto (teste 11)', () => {
  it('no teto exato passa; um centavo acima não', () => {
    expect(validarDesconto(desconto({ precoFinalCentavos: NOVENTA }), TETO)).toMatchObject({
      descontoCentavos: VALOR_1000,
      percentual: VALOR_10,
      tetoPercentual: VALOR_10,
    });

    expect(
      codigoDe(() => validarDesconto(desconto({ precoFinalCentavos: NOVENTA - 1 }), TETO)),
    ).toBe(C.DESCONTO_ACIMA_DO_TETO);
  });

  it('pelo percentual: 10% passa, 10,01% não', () => {
    expect(validarDesconto(desconto({ percentual: VALOR_10 }), TETO).precoFinalCentavos).toBe(
      NOVENTA,
    );

    expect(codigoDe(() => validarDesconto(desconto({ percentual: VALOR_10_01 }), TETO))).toBe(
      C.DESCONTO_ACIMA_DO_TETO,
    );
  });

  it('teto do produto: 20% passa no produto com teto próprio, não nos outros', () => {
    expect(
      validarDesconto(desconto({ percentual: VALOR_20, produtoId: PRODUTO }), TETO)
        .precoFinalCentavos,
    ).toBe(OITENTA);

    expect(
      codigoDe(() => validarDesconto(desconto({ percentual: VALOR_20, produtoId: OUTRO }), TETO)),
    ).toBe(C.DESCONTO_ACIMA_DO_TETO);
  });

  it('sem teto: só desconto zero passa', () => {
    expect(
      validarDesconto(desconto({ percentual: 0 }), { percentualMaximo: null }).descontoCentavos,
    ).toBe(0);

    expect(codigoDe(() => validarDesconto(desconto({ percentual: 1 }), null))).toBe(
      C.DESCONTO_ACIMA_DO_TETO,
    );
  });

  it('final maior que o cheio, final e percentual que não batem, nada informado: inválido', () => {
    expect(codigoDe(() => validarDesconto(desconto({ precoFinalCentavos: CEM + 1 }), TETO))).toBe(
      C.VALOR_INVALIDO,
    );

    expect(
      codigoDe(() =>
        validarDesconto(desconto({ precoFinalCentavos: NOVENTA, percentual: VALOR_5 }), TETO),
      ),
    ).toBe(C.VALOR_INVALIDO);

    expect(codigoDe(() => validarDesconto(desconto({}), TETO))).toBe(C.VALOR_INVALIDO);
  });

  it('desconto de 100% (preço zero) só com teto 100', () => {
    expect(codigoDe(() => validarDesconto(desconto({ precoFinalCentavos: 0 }), TETO))).toBe(
      C.DESCONTO_ACIMA_DO_TETO,
    );

    expect(
      validarDesconto(desconto({ precoFinalCentavos: 0 }), { percentualMaximo: VALOR_100 })
        .percentual,
    ).toBe(VALOR_100);
  });

  it('desconto negativo (aumento disfarçado) e preço cheio absurdo: inválido', () => {
    expect(codigoDe(() => validarDesconto(desconto({ percentual: VALOR_MENOS_10 }), TETO))).toBe(
      C.VALOR_INVALIDO,
    );

    expect(
      codigoDe(() =>
        validarDesconto(desconto({ precoCheioCentavos: VALOR_1E12, percentual: VALOR_5 }), TETO),
      ),
    ).toBe(C.VALOR_INVALIDO);
  });
});

describe('conferirValores (o ponto único do motor)', () => {
  const ferramenta = {
    concedeDesconto: true,
    valores: (entrada) => [
      { tipo: 'valor', campo: 'total', centavos: entrada.totalCentavos },
      {
        tipo: 'desconto',
        campo: 'percentual',
        precoCheioCentavos: entrada.totalCentavos,
        percentual: entrada.percentual,
      },
    ],
  };

  it('ferramenta de desconto sem teto definido: sem_teto_de_desconto', () => {
    expect(
      codigoDe(() =>
        conferirValores(
          ferramenta,
          { totalCentavos: CEM, percentual: 0 },
          {
            percentualMaximo: null,
            porProduto: [],
          },
        ),
      ),
    ).toBe(C.SEM_TETO_DE_DESCONTO);
  });

  it('dentro do teto devolve o conferido; acima recusa', () => {
    expect(
      conferirValores(ferramenta, { totalCentavos: CEM, percentual: VALOR_10 }, TETO),
    ).toMatchObject({
      valores: [CEM],
      descontos: [{ precoFinalCentavos: NOVENTA }],
    });

    expect(
      codigoDe(() =>
        conferirValores(ferramenta, { totalCentavos: CEM, percentual: VALOR_30 }, TETO),
      ),
    ).toBe(C.DESCONTO_ACIMA_DO_TETO);
  });

  it('`valores` que lança, devolve não-lista ou tipo desconhecido: valor_invalido', () => {
    const quebrada = {
      valores: () => {
        throw new Error('x');
      },
    };
    const naoLista = { valores: () => 'x' };
    const tipoEstranho = { valores: () => [{ tipo: 'brinde', campo: 'b' }] };

    expect(codigoDe(() => conferirValores(quebrada, {}, TETO))).toBe(C.VALOR_INVALIDO);
    expect(codigoDe(() => conferirValores(naoLista, {}, TETO))).toBe(C.VALOR_INVALIDO);
    expect(codigoDe(() => conferirValores(tipoEstranho, {}, TETO))).toBe(C.VALOR_INVALIDO);
  });

  it('ferramenta sem valores declarados: nada a conferir', () => {
    expect(conferirValores({}, { qualquer: 1 }, null)).toEqual({ valores: [], descontos: [] });
  });
});
