/**
 * @file Testes da busca nas conversas (S2-G04): normalização, consulta preparada e trecho
 * destacado em segmentos (sem HTML).
 */
import { describe, expect, it } from 'vitest';

import { montarTrecho, normalizarTexto, prepararBusca } from './busca.js';
import { LIMITES_DA_BUSCA } from './constants.js';

const MUITO_LONGO = 600;
const RETICENCIAS_DO_TRECHO = 2;

describe('normalizarTexto', () => {
  it('minúsculas e sem acento, com o mesmo comprimento', () => {
    expect(normalizarTexto('Preço do ORÇAMENTO, São João')).toBe('preco do orcamento, sao joao');
    expect(normalizarTexto('Ação')).toHaveLength('Ação'.length);
  });
});

describe('prepararBusca', () => {
  it('monta o tsquery com prefixo e sem repetição', () => {
    expect(prepararBusca('  Preço preço  horário ')).toEqual({
      termos: ['preco', 'horario'],
      tsquery: 'preco:* & horario:*',
      digitos: null,
    });
  });

  it('operadores do tsquery digitados não passam', () => {
    const { tsquery, termos } = prepararBusca("a' | !b:* & (c) <-> d\\");

    expect(termos).toEqual(['a', 'b', 'c', 'd']);
    expect(tsquery).toMatch(/^[a-z0-9:* &]+$/);
  });

  it('só símbolos: sem termos e sem tsquery', () => {
    expect(prepararBusca('@@ !!')).toEqual({ termos: [], tsquery: null, digitos: null });
  });

  it('telefone: só dígitos viram `digitos`; texto com letra, não', () => {
    expect(prepararBusca('+55 (11) 98765').digitos).toBe('551198765');
    expect(prepararBusca('1 9').digitos).toBeNull();
    expect(prepararBusca('ana 11987').digitos).toBeNull();
  });

  it('limita os termos', () => {
    const { termos } = prepararBusca('a1 b2 c3 d4 e5 f6 g7 h8');

    expect(termos).toHaveLength(LIMITES_DA_BUSCA.TERMOS_MAXIMOS);
  });
});

describe('montarTrecho', () => {
  it('destaca o acerto ignorando acento e caixa, preservando o texto original', () => {
    const { achou, segmentos } = montarTrecho('Qual o PREÇO do plano?', ['preco']);

    expect(achou).toBe(true);

    expect(segmentos).toEqual([
      { texto: 'Qual o ', destaque: false },
      { texto: 'PREÇO', destaque: true },
      { texto: ' do plano?', destaque: false },
    ]);
  });

  it('o radical casa a variação ("casas" acha "casa")', () => {
    const { achou, segmentos } = montarTrecho('Vendo uma casa grande', ['casas']);

    expect(achou).toBe(true);
    expect(segmentos.find((segmento) => segmento.destaque)?.texto).toBe('casa');
  });

  it('texto longo: corta em volta do acerto com reticências', () => {
    const texto = `${'a '.repeat(MUITO_LONGO)}orçamento ${'b '.repeat(MUITO_LONGO)}`;
    const { segmentos } = montarTrecho(texto, ['orcamento']);
    const total = segmentos.map((segmento) => segmento.texto).join('');

    expect(segmentos[0]).toEqual({ texto: '…', destaque: false });
    expect(segmentos.at(-1)).toEqual({ texto: '…', destaque: false });
    expect(total.length).toBeLessThanOrEqual(LIMITES_DA_BUSCA.TRECHO + RETICENCIAS_DO_TRECHO);

    expect(segmentos.filter((segmento) => segmento.destaque)).toEqual([
      { texto: 'orçamento', destaque: true },
    ]);
  });

  it('sem acerto: o começo, sem destaque; texto vazio: nenhum segmento', () => {
    expect(montarTrecho('Olá, tudo bem?', ['xyz'])).toEqual({
      achou: false,
      segmentos: [{ texto: 'Olá, tudo bem?', destaque: false }],
    });

    expect(montarTrecho(null, ['a'])).toEqual({ achou: false, segmentos: [] });
    expect(montarTrecho('   ', ['a']).segmentos).toEqual([]);
  });

  it('HTML no texto sai como texto puro (o front não interpreta)', () => {
    const { segmentos } = montarTrecho('<img src=x onerror=alert(1)> oi', ['oi']);

    expect(segmentos.map((segmento) => segmento.texto).join('')).toBe(
      '<img src=x onerror=alert(1)> oi',
    );
  });

  it('une faixas que se encostam', () => {
    const { segmentos } = montarTrecho('maria silva', ['maria', 'ria', 'silva']);

    expect(segmentos.filter((segmento) => segmento.destaque).map((s) => s.texto)).toEqual([
      'maria',
      'silva',
    ]);
  });
});
