import { describe, expect, it } from 'vitest';

import { precosProibidos, textosQueAutorizamPreco, valoresEmReais } from './preco.js';

const PLANO = 9990;
const ANUAL = 120000;
const INSTALACAO = 5000;
const MIL_E_POUCO = 123456;
const QUINZE_E_MEIO = 1550;
const TREZENTOS = 30000;
const INVENTADO = 8990;

const CATALOGO = [
  { preco: { centavos: PLANO, aPartirDe: false } },
  { preco: { centavos: ANUAL, aPartirDe: false } },
  { preco: { centavos: INSTALACAO, aPartirDe: true } },
  { preco: null },
];
const SEM_BASE = { catalogo: CATALOGO, autorizados: [] };

describe('valoresEmReais', () => {
  it('lê R$ com vírgula, ponto de milhar, sem espaço e "reais"', () => {
    const texto = 'R$ 99,90, R$1.200, R$ 1.234,56, R$ 15.5 e 300 reais';

    expect(valoresEmReais(texto).map((v) => v.centavos)).toEqual([
      PLANO,
      ANUAL,
      MIL_E_POUCO,
      QUINZE_E_MEIO,
      TREZENTOS,
    ]);
  });

  it('ignora número sem moeda (hora, quantidade)', () => {
    expect(valoresEmReais('Das 9h às 18h, 3 unidades, dia 12')).toEqual([]);
  });
});

describe('precosProibidos (VEN-04)', () => {
  it('preço do catálogo passa', () => {
    expect(precosProibidos('O plano sai por R$ 99,90.', SEM_BASE)).toEqual([]);
    expect(precosProibidos('Fica R$ 1.200,00.', SEM_BASE)).toEqual([]);
  });

  it('preço inventado é barrado', () => {
    expect(precosProibidos('Faço por R$ 89,90 pra você.', SEM_BASE)).toEqual([
      { centavos: INVENTADO, motivo: 'fora_do_catalogo' },
    ]);
  });

  it('total calculado pelo modelo é barrado', () => {
    expect(precosProibidos('Dois saem por R$ 199,80.', SEM_BASE)).toHaveLength(1);
  });

  it('item "a partir de" exige o "a partir de" antes do valor', () => {
    expect(precosProibidos('A instalação é a partir de R$ 50,00.', SEM_BASE)).toEqual([]);

    expect(precosProibidos('A instalação custa R$ 50.', SEM_BASE)).toEqual([
      { centavos: INSTALACAO, motivo: 'sem_a_partir_de' },
    ]);
  });

  it('catálogo vazio: qualquer preço é barrado', () => {
    expect(precosProibidos('Custa R$ 10', { catalogo: [], autorizados: [] })).toHaveLength(1);
  });

  it('valor da base do dono ou dito pelo cliente passa', () => {
    const autorizados = textosQueAutorizamPreco(
      {
        instrucoes: '',
        faq: [{ pergunta: 'Frete?', resposta: 'O frete é R$ 15,00.' }],
        dadosFixos: [],
      },
      [
        { direcao: 'entrada', texto: 'Tenho uns 500 reais' },
        { direcao: 'saida', texto: 'R$ 77' },
      ],
    );

    expect(
      precosProibidos('Frete de R$ 15,00; com R$ 500 dá.', { catalogo: [], autorizados }),
    ).toEqual([]);

    expect(precosProibidos('R$ 77', { catalogo: [], autorizados })).toHaveLength(1);
  });

  it('sem valor no texto: nada a conferir', () => {
    expect(precosProibidos(null, SEM_BASE)).toEqual([]);
  });
});
