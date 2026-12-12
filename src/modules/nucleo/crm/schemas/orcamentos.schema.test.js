/* eslint-disable no-magic-numbers -- casos de conta: centavos e percentuais literais, para a tabela ser lida como a regra */
import { describe, expect, it } from 'vitest';

import {
  criarOrcamentoBodySchema,
  editarOrcamentoBodySchema,
  mudarSituacaoBodySchema,
  novaVersaoBodySchema,
  rascunhoDaApiSchema,
  sanearTexto,
} from './orcamentos.schema.js';

const base = {
  itens: [{ nome: 'Consulta', quantidade: 1, precoUnitarioCentavos: 10_000 }],
  validade: '2026-12-31',
};

describe('entrada do orçamento (S2-D02)', () => {
  it('aceita o mínimo e preenche os padrões', () => {
    expect(criarOrcamentoBodySchema.parse(base)).toEqual({
      itens: [
        {
          catalogoItemId: null,
          nome: 'Consulta',
          quantidade: 1,
          precoUnitarioCentavos: 10_000,
          descontoPercentual: 0,
        },
      ],
      descontoGeralPercentual: 0,
      validade: '2026-12-31',
      observacoes: null,
      excederTeto: false,
    });
  });

  it('total vindo do cliente é recusado (o back sempre calcula)', () => {
    expect(criarOrcamentoBodySchema.safeParse({ ...base, totalCentavos: 1 }).success).toBe(false);

    expect(
      criarOrcamentoBodySchema.safeParse({
        ...base,
        itens: [{ ...base.itens[0], totalCentavos: 1 }],
      }).success,
    ).toBe(false);
  });

  it('percentual com mais de 2 casas, negativo ou acima de 100 é recusado', () => {
    for (const descontoPercentual of [10.125, -1, 100.5, '10']) {
      expect(
        criarOrcamentoBodySchema.safeParse({
          ...base,
          itens: [{ ...base.itens[0], descontoPercentual }],
        }).success,
      ).toBe(false);
    }

    expect(
      criarOrcamentoBodySchema.safeParse({ ...base, descontoGeralPercentual: 12.34 }).success,
    ).toBe(true);
  });

  it('quantidade inteira de 1 a 9999; preço inteiro não negativo; até 50 itens', () => {
    const comItem = (mudanca) => ({ ...base, itens: [{ ...base.itens[0], ...mudanca }] });

    expect(criarOrcamentoBodySchema.safeParse(comItem({ quantidade: 0 })).success).toBe(false);
    expect(criarOrcamentoBodySchema.safeParse(comItem({ quantidade: 1.5 })).success).toBe(false);
    expect(criarOrcamentoBodySchema.safeParse(comItem({ quantidade: 10_000 })).success).toBe(false);

    expect(criarOrcamentoBodySchema.safeParse(comItem({ precoUnitarioCentavos: -1 })).success).toBe(
      false,
    );

    expect(
      criarOrcamentoBodySchema.safeParse(comItem({ precoUnitarioCentavos: 10.5 })).success,
    ).toBe(false);

    expect(
      criarOrcamentoBodySchema.safeParse({ ...base, itens: Array(51).fill(base.itens[0]) }).success,
    ).toBe(false);

    expect(criarOrcamentoBodySchema.safeParse({ ...base, itens: [] }).success).toBe(false);
  });

  it('validade só em data real AAAA-MM-DD', () => {
    for (const validade of ['2026-02-30', '31/12/2026', '2026-1-1', '']) {
      expect(criarOrcamentoBodySchema.safeParse({ ...base, validade }).success).toBe(false);
    }
  });

  it('observações saneadas: sem controle nem invisível, quebras normalizadas, vazio vira null', () => {
    expect(sanearTexto('  Olá\u0000​ mundo \r\n\r\n\r\n\r\nfim\t ')).toBe('Olá mundo \n\nfim');
    expect(sanearTexto(' ​ ')).toBeNull();
    expect(criarOrcamentoBodySchema.parse({ ...base, observacoes: '   ' }).observacoes).toBeNull();

    expect(
      criarOrcamentoBodySchema.safeParse({ ...base, observacoes: 'x'.repeat(501) }).success,
    ).toBe(false);
  });

  it('edição exige a versão; situação só enviado, aceito ou recusado', () => {
    expect(editarOrcamentoBodySchema.safeParse(base).success).toBe(false);
    expect(editarOrcamentoBodySchema.safeParse({ ...base, versao: 2 }).success).toBe(true);

    expect(mudarSituacaoBodySchema.safeParse({ situacao: 'rascunho', versao: 1 }).success).toBe(
      false,
    );

    expect(mudarSituacaoBodySchema.parse({ situacao: 'enviado', versao: 1 })).toEqual({
      situacao: 'enviado',
      versao: 1,
      excederTeto: false,
    });

    expect(novaVersaoBodySchema.parse(undefined)).toEqual({ excederTeto: false });
    expect(novaVersaoBodySchema.parse({ excederTeto: true })).toEqual({ excederTeto: true });
  });

  it('API pública: validade opcional e sem exceção de teto', () => {
    expect(rascunhoDaApiSchema.safeParse({ itens: base.itens }).success).toBe(true);
    expect(rascunhoDaApiSchema.safeParse({ ...base, excederTeto: true }).success).toBe(false);
  });
});
