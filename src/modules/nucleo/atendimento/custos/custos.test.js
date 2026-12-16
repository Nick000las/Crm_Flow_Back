/* eslint-disable no-magic-numbers -- valores de dinheiro e contagens literais deixam as contas dos testes legíveis */
import { describe, expect, it } from 'vitest';

import { custoDaMeta, totalDoMes, ultimosMeses } from './calculo.js';
import { CONFIGURACAO_DOS_CUSTOS_DA_META, custosDaMetaSchema } from './configuracao.js';

const TRES = 3;
const DEZ = 10;
const CEM = 100;
const DOZE = 12;
const VALOR_MARKETING = 0.3625;
const VALOR_UTILIDADE = 0.0525;

const vazios = { marketing: null, utility: null, authentication: null };

describe('ultimosMeses', () => {
  it('vai do mês atual para trás e vira o ano', () => {
    expect(ultimosMeses('2026-02', TRES)).toEqual(['2026-02', '2026-01', '2025-12']);
    expect(ultimosMeses('2026-12', DOZE)).toHaveLength(DOZE);
    expect(ultimosMeses('2026-12', DOZE).at(-1)).toBe('2026-01');
  });
});

describe('custoDaMeta', () => {
  it('sem valor informado, só a contagem: nada de custo', () => {
    const r = custoDaMeta({ marketing: DEZ, utility: TRES }, vazios);

    expect(r.custoCentavos).toBeNull();
    expect(r.completo).toBe(false);

    expect(r.porCategoria.find((c) => c.categoria === 'marketing')).toMatchObject({
      quantidade: DEZ,
      custoCentavos: null,
    });
  });

  it('com valor, conta x valor em centavos, sem erro de ponto flutuante', () => {
    const r = custoDaMeta(
      { marketing: DEZ, utility: CEM },
      { marketing: VALOR_MARKETING, utility: VALOR_UTILIDADE, authentication: null },
    );

    expect(r.custoCentavos).toBe(887.5);
    expect(r.completo).toBe(true);
  });

  it('valor só de uma categoria: soma parcial e completo = false se outra tem envio', () => {
    const r = custoDaMeta(
      { marketing: 1, utility: 1 },
      { marketing: VALOR_MARKETING, utility: null, authentication: null },
    );

    expect(r.custoCentavos).toBe(36.25);
    expect(r.completo).toBe(false);
  });

  it('categoria sem envio e sem valor não deixa o mês incompleto', () => {
    const r = custoDaMeta({ marketing: 1 }, { ...vazios, marketing: 1 });

    expect(r.completo).toBe(true);
    expect(r.custoCentavos).toBe(CEM);
  });
});

describe('totalDoMes', () => {
  it('soma IA e Meta e marca parcial', () => {
    expect(totalDoMes(1.5, { custoCentavos: 2.5, completo: true })).toEqual({
      totalCentavos: 4,
      parcial: false,
    });

    expect(totalDoMes(1.5, { custoCentavos: null, completo: false })).toEqual({
      totalCentavos: 1.5,
      parcial: true,
    });
  });
});

describe('configuração dos custos da Meta', () => {
  it('o padrão é tudo vazio, em BRL', () => {
    expect(CONFIGURACAO_DOS_CUSTOS_DA_META.padroes.generico).toEqual({
      moeda: 'BRL',
      valoresPorMensagem: vazios,
    });
  });

  it('aceita valor com até 4 casas ou null', () => {
    const ok = custosDaMetaSchema.safeParse({
      valoresPorMensagem: { ...vazios, marketing: VALOR_MARKETING },
    });

    expect(ok.success).toBe(true);
    expect(ok.data.moeda).toBe('BRL');
  });

  it.each([
    ['negativo', -1],
    ['5 casas', 0.12345],
    ['acima do limite', 1001],
    ['texto', '0.3'],
    ['NaN', Number.NaN],
  ])('recusa valor %s', (_nome, valor) => {
    expect(
      custosDaMetaSchema.safeParse({ valoresPorMensagem: { ...vazios, utility: valor } }).success,
    ).toBe(false);
  });

  it('recusa moeda diferente de BRL, categoria desconhecida e campo extra', () => {
    expect(custosDaMetaSchema.safeParse({ moeda: 'USD', valoresPorMensagem: vazios }).success).toBe(
      false,
    );

    expect(
      custosDaMetaSchema.safeParse({ valoresPorMensagem: { ...vazios, service: 0.1 } }).success,
    ).toBe(false);

    expect(custosDaMetaSchema.safeParse({ valoresPorMensagem: vazios, x: 1 }).success).toBe(false);
  });
});
