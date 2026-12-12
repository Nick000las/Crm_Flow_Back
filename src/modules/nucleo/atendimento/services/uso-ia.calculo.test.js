import { describe, expect, it } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { MOTIVOS_DO_BLOQUEIO_DA_IA, PRECOS_IA } from '../constants.js';
import {
  chegouAoTeto,
  custoEmCentavos,
  mesDoInstante,
  motivoDoBloqueio,
  percentualDoTeto,
  precoDoModelo,
  segundosEmMinutos,
  validarMes,
} from './uso-ia.calculo.js';

const MILHAO = 1_000_000;
const MIL = 1_000;
const QUINHENTOS = 500;
const QUATROCENTOS = 400;
const CUSTO_DE_1M_DE_ENTRADA = 90;
const CUSTO_DE_MIL_E_QUINHENTOS = 0.27;
const CUSTO_COM_CACHE = 0.252;
const CUSTO_DE_UM_TOKEN = 0.0001;
const TETO = 100;
const TETO_ZERO = 0;
const OITENTA = 80;
const CEM = 100;
const CORTADO = 79.99;
const CAMBIO = 6;
const PRECO_ENTRADA = 0.15;
const PRECO_CACHE = 0.075;
const PRECO_SAIDA = 0.6;
const NOVENTA_E_NOVE_E_NOVENTA_E_NOVE = 99.99;
const MES_COMO_NUMERO = 202_611;
const FUSO_SP = 'America/Sao_Paulo';
const FUSO_MANAUS = 'America/Manaus';
const PRECO_POR_MINUTO = 0.006;
const CUSTO_DE_1_MINUTO = 3.6;
const CUSTO_DE_MEIO_MINUTO = 1.8;
const CUSTO_DE_UM_SEGUNDO = 0.06;
const MEIO_MINUTO = 0.5;
const PRECISAO = 2;
const SEGUNDOS_DE_UM_MINUTO = 60;
const SEGUNDOS_DE_UM_MINUTO_E_MEIO = 90;
const UM_MINUTO_E_MEIO = 1.5;
const UM_SEGUNDO_EM_MINUTOS = 0.0167;
const TETO_DE_10_CENTAVOS = 10;
const TOKENS_DE_5_CENTAVOS = 55_556;

const CUSTO_DE_1M_DE_EMBEDDINGS = 12;

describe('tabela de preços', () => {
  it('é versionada, com data e câmbio, e tem gpt-4o-mini e os modelos gratuitos da Groq', () => {
    expect(PRECOS_IA.VERSAO).toBe('2026-12-11');
    expect(PRECOS_IA.CONFERIDO_EM).toBe('2026-12-11');
    expect(PRECOS_IA.CAMBIO_REAIS_POR_DOLAR).toBe(CAMBIO);

    expect(Object.keys(PRECOS_IA.MODELOS)).toEqual([
      'gpt-4o-mini',
      'openai/gpt-oss-20b',
      'openai/gpt-oss-120b',
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'whisper-1',
      'whisper-large-v3-turbo',
      'text-embedding-3-small',
    ]);

    expect(precoDoModelo('whisper-1')).toEqual({ unidade: 'minutos', porMinuto: PRECO_POR_MINUTO });
    expect(precoDoModelo('whisper-large-v3-turbo')).toEqual({ unidade: 'minutos', porMinuto: 0 });

    expect(precoDoModelo('gpt-4o-mini')).toEqual({
      unidade: 'tokens',
      entrada: PRECO_ENTRADA,
      entradaEmCache: PRECO_CACHE,
      saida: PRECO_SAIDA,
    });
  });

  it('modelo fora da tabela não tem preço (inclusive nomes herdados de Object)', () => {
    expect(precoDoModelo('gpt-5')).toBeNull();
    expect(precoDoModelo('toString')).toBeNull();
  });
});

describe('custoEmCentavos', () => {
  it('1M de tokens de entrada no gpt-4o-mini: US$ 0,15 a R$ 6 = 90 centavos', () => {
    expect(custoEmCentavos({ modelo: 'gpt-4o-mini', tokensEntrada: MILHAO, tokensSaida: 0 })).toBe(
      CUSTO_DE_1M_DE_ENTRADA,
    );
  });

  it('soma entrada e saída, com fração de centavo', () => {
    expect(
      custoEmCentavos({ modelo: 'gpt-4o-mini', tokensEntrada: MIL, tokensSaida: QUINHENTOS }),
    ).toBe(CUSTO_DE_MIL_E_QUINHENTOS);
  });

  it('tokens em cache saem pelo preço de cache e o resto da entrada pelo de entrada', () => {
    expect(
      custoEmCentavos({
        modelo: 'gpt-4o-mini',
        tokensEntrada: MIL,
        tokensSaida: QUINHENTOS,
        tokensCache: QUATROCENTOS,
      }),
    ).toBe(CUSTO_COM_CACHE);
  });

  it('cache maior que a entrada não gera custo negativo (conta como a entrada toda)', () => {
    const custo = custoEmCentavos({
      modelo: 'gpt-4o-mini',
      tokensEntrada: QUATROCENTOS,
      tokensSaida: 0,
      tokensCache: MIL,
    });

    expect(custo).toBeGreaterThanOrEqual(0);

    expect(custo).toBe(
      custoEmCentavos({
        modelo: 'gpt-4o-mini',
        tokensEntrada: QUATROCENTOS,
        tokensSaida: 0,
        tokensCache: QUATROCENTOS,
      }),
    );
  });

  it('guarda 4 casas: um token vale 0,0001 centavo (arredonda, não zera)', () => {
    expect(custoEmCentavos({ modelo: 'gpt-4o-mini', tokensEntrada: 1, tokensSaida: 0 })).toBe(
      CUSTO_DE_UM_TOKEN,
    );
  });

  it.each(
    Object.keys(PRECOS_IA.MODELOS).filter(
      (modelo) =>
        PRECOS_IA.MODELOS[modelo].unidade === 'tokens' &&
        !['gpt-4o-mini', 'text-embedding-3-small'].includes(modelo),
    ),
  )('Groq gratuita (%s): custo 0, mesmo contando tokens', (modelo) => {
    expect(
      custoEmCentavos({ modelo, tokensEntrada: MILHAO, tokensSaida: MILHAO, tokensCache: MIL }),
    ).toBe(0);
  });

  it('embeddings: text-embedding-3-small a US$ 0,02 por 1M tokens = 12 centavos por 1M', () => {
    expect(custoEmCentavos({ modelo: 'text-embedding-3-small', tokensEntrada: MILHAO })).toBe(
      CUSTO_DE_1M_DE_EMBEDDINGS,
    );
  });

  it('minutos: whisper-1 a US$ 0,006/min e R$ 6 = 3,6 centavos por minuto', () => {
    const custo = (/** @type {number} */ quantidade) =>
      custoEmCentavos({ modelo: 'whisper-1', unidade: 'minutos', quantidade });

    expect(custo(1)).toBe(CUSTO_DE_1_MINUTO);
    expect(custo(MEIO_MINUTO)).toBe(CUSTO_DE_MEIO_MINUTO);
    expect(custo(UM_SEGUNDO_EM_MINUTOS)).toBeCloseTo(CUSTO_DE_UM_SEGUNDO, PRECISAO);
  });

  it('minutos na Groq gratuita (whisper-large-v3-turbo): custo 0, os minutos são contados', () => {
    expect(
      custoEmCentavos({ modelo: 'whisper-large-v3-turbo', unidade: 'minutos', quantidade: MIL }),
    ).toBe(0);
  });

  it('unidade diferente da do modelo: null (nos dois sentidos)', () => {
    expect(
      custoEmCentavos({ modelo: 'whisper-1', tokensEntrada: MIL, tokensSaida: MIL }),
    ).toBeNull();

    expect(
      custoEmCentavos({ modelo: 'gpt-4o-mini', unidade: 'minutos', quantidade: 1 }),
    ).toBeNull();
  });

  it('modelo fora da tabela: null (quem chama recusa)', () => {
    expect(custoEmCentavos({ modelo: 'gpt-5', tokensEntrada: MIL, tokensSaida: MIL })).toBeNull();
  });
});

describe('percentual do teto', () => {
  it('é cortado em 2 casas, nunca arredondado para cima', () => {
    expect(percentualDoTeto('79.9999', TETO)).toBe(CORTADO);
    expect(percentualDoTeto('80.0000', TETO)).toBe(OITENTA);
    expect(percentualDoTeto('100.0000', TETO)).toBe(CEM);
    expect(percentualDoTeto('99.9999', TETO)).toBe(NOVENTA_E_NOVE_E_NOVENTA_E_NOVE);
  });

  it('sem teto, ou com teto 0, não há percentual', () => {
    expect(percentualDoTeto('10.0000', null)).toBeNull();
    expect(percentualDoTeto('10.0000', TETO_ZERO)).toBeNull();
  });

  it('chegar ao teto é comparar sem erro de ponto flutuante', () => {
    expect(chegouAoTeto('99.9999', TETO)).toBe(false);
    expect(chegouAoTeto('100.0000', TETO)).toBe(true);
    expect(chegouAoTeto(0, TETO_ZERO)).toBe(true);
  });
});

describe('motivoDoBloqueio', () => {
  const base = { iaLigada: true, tetoCentavos: TETO, total: '0.0000' };

  it('IA desligada vem primeiro', () => {
    expect(motivoDoBloqueio({ ...base, iaLigada: false, tetoCentavos: null })).toBe(
      MOTIVOS_DO_BLOQUEIO_DA_IA.IA_DESLIGADA,
    );
  });

  it('sem teto: teto_nao_definido', () => {
    expect(motivoDoBloqueio({ ...base, tetoCentavos: null })).toBe('teto_nao_definido');
  });

  it('teto 0 bloqueia como teto_mensal', () => {
    expect(motivoDoBloqueio({ ...base, tetoCentavos: TETO_ZERO })).toBe('teto_mensal');
  });

  it('abaixo do teto passa; no teto, barra', () => {
    expect(motivoDoBloqueio({ ...base, total: '99.9999' })).toBeNull();
    expect(motivoDoBloqueio({ ...base, total: '100.0000' })).toBe('teto_mensal');
  });
});

describe('mês no fuso da empresa', () => {
  it('23h30 de 31/10 em São Paulo ainda é outubro (já é novembro em UTC)', () => {
    const instante = new Date('2026-11-01T02:30:00Z');

    expect(mesDoInstante(instante, FUSO_SP)).toBe('2026-10');
    expect(mesDoInstante(instante, 'UTC')).toBe('2026-11');
  });

  it('cada fuso vê o seu mês', () => {
    const instante = new Date('2026-12-01T03:30:00Z');

    expect(mesDoInstante(instante, FUSO_SP)).toBe('2026-12');
    expect(mesDoInstante(instante, FUSO_MANAUS)).toBe('2026-11');
  });

  it('validarMes aceita AAAA-MM e recusa o resto com 400', () => {
    expect(validarMes('2026-11')).toBe('2026-11');

    for (const ruim of [
      '2026-13',
      '2026-00',
      '26-11',
      '2026-1',
      '2026-11-01',
      '',
      undefined,
      MES_COMO_NUMERO,
    ]) {
      expect(() => validarMes(ruim)).toThrow(
        expect.objectContaining({ statusCode: HTTP_STATUS.BAD_REQUEST }),
      );
    }
  });
});

describe('segundosEmMinutos', () => {
  it('converte segundos em minutos, com 4 casas', () => {
    expect(segundosEmMinutos(SEGUNDOS_DE_UM_MINUTO)).toEqual({ minutos: 1, duracaoAusente: false });

    expect(segundosEmMinutos(SEGUNDOS_DE_UM_MINUTO_E_MEIO)).toEqual({
      minutos: UM_MINUTO_E_MEIO,
      duracaoAusente: false,
    });

    expect(segundosEmMinutos(1)).toEqual({ minutos: UM_SEGUNDO_EM_MINUTOS, duracaoAusente: false });
  });

  it.each([undefined, null, 0, -1, Number.NaN, '12'])(
    'duração %s: mínimo de 1 segundo e marca a ausência',
    (duracao) => {
      expect(segundosEmMinutos(duracao)).toEqual({
        minutos: UM_SEGUNDO_EM_MINUTOS,
        duracaoAusente: true,
      });
    },
  );
});

describe('teto único: tokens e minutos somam em centavos', () => {
  it('5 centavos de tokens + 5,4 de minutos chegam ao teto de 10 (cada um sozinho, não)', () => {
    const emTokens = /** @type {number} */ (
      custoEmCentavos({
        modelo: 'gpt-4o-mini',
        tokensEntrada: TOKENS_DE_5_CENTAVOS,
        tokensSaida: 0,
      })
    );

    const emMinutos = /** @type {number} */ (
      custoEmCentavos({ modelo: 'whisper-1', unidade: 'minutos', quantidade: 1 + MEIO_MINUTO })
    );

    expect(chegouAoTeto(emTokens, TETO_DE_10_CENTAVOS)).toBe(false);
    expect(chegouAoTeto(emMinutos, TETO_DE_10_CENTAVOS)).toBe(false);
    expect(chegouAoTeto(emTokens + emMinutos, TETO_DE_10_CENTAVOS)).toBe(true);

    expect(
      motivoDoBloqueio({
        iaLigada: true,
        tetoCentavos: TETO_DE_10_CENTAVOS,
        total: emTokens + emMinutos,
      }),
    ).toBe(MOTIVOS_DO_BLOQUEIO_DA_IA.TETO_MENSAL);
  });
});
