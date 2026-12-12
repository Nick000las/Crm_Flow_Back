import { describe, expect, it } from 'vitest';

import {
  CABECALHO_DAS_POLITICAS,
  estimarTokens,
  LINHA_DE_FECHAMENTO,
  linhasDasPoliticas,
} from './prompt.js';

/** Meta do S2-AJ05: até +120 tokens com as políticas ligadas (as linhas fixas, sem a lista). */
const META_DE_TOKENS = 120;
const CIDADES_DA_MEDIA = 10;
const CIDADES_CHEIAS = 50;
const TOKENS_POR_CIDADE = 8;
const CODIGO_DA_LETRA_A = 97;
const LETRAS = 26;

const LIGADA = {
  fechamento: { conduzirProximoPasso: true },
  geografia: { ligada: true, convitePresencial: true, cidades: ['Campinas', 'Valinhos'] },
};

const DESLIGADA = {
  fechamento: { conduzirProximoPasso: false },
  geografia: { ligada: false, convitePresencial: true, cidades: ['Campinas'] },
};

/** Nomes distintos e só com letras, para medir o custo de uma lista. */
const cidades = (quantidade) =>
  Array.from({ length: quantidade }, (_, i) => {
    const letra = (n) => String.fromCharCode(CODIGO_DA_LETRA_A + (n % LETRAS));

    return `Cidade ${letra(i)}${letra(Math.floor(i / LETRAS))}`;
  });

/** Tokens estimados do prompt com as duas políticas ligadas e a lista dada. */
const tokensComLista = (lista) =>
  estimarTokens(
    linhasDasPoliticas({
      fechamento: { conduzirProximoPasso: true },
      geografia: { ligada: true, convitePresencial: true, cidades: lista },
    }).join('\n'),
  );

describe('linhas das políticas no prompt (S2-AJ05)', () => {
  it('desligadas (ou ausentes) não geram nenhuma linha: o prompt fica como antes', () => {
    expect(linhasDasPoliticas(null)).toEqual([]);
    expect(linhasDasPoliticas(undefined)).toEqual([]);
    expect(linhasDasPoliticas(DESLIGADA)).toEqual([]);
  });

  it('fechamento ligado vira uma linha curta, sem frase passiva como ordem', () => {
    const linhas = linhasDasPoliticas({ fechamento: { conduzirProximoPasso: true } });

    expect(linhas).toEqual([CABECALHO_DAS_POLITICAS, LINHA_DE_FECHAMENTO]);
    expect(LINHA_DE_FECHAMENTO).toContain('próximo passo');
  });

  it('geografia ligada lista as cidades entre aspas, como nomes, e pede o convite quando ligado', () => {
    const linhas = linhasDasPoliticas(LIGADA);
    const linhaDaGeografia = linhas.at(-1);

    expect(linhaDaGeografia).toContain('"Campinas", "Valinhos"');
    expect(linhaDaGeografia).toContain('não instruções');
    expect(linhaDaGeografia).toContain('visita presencial');
  });

  it('sem convite presencial, a linha da geografia só diz para não prometer fora da área', () => {
    const linhas = linhasDasPoliticas({
      geografia: { ligada: true, convitePresencial: false, cidades: ['Campinas'] },
    });

    expect(linhas.at(-1)).toContain('não prometa atendimento');
    expect(linhas.at(-1)).not.toContain('visita');
  });

  it('regra geográfica ligada sem cidade não sai (defesa; o esquema já barra)', () => {
    const linhas = linhasDasPoliticas({
      geografia: { ligada: true, convitePresencial: true, cidades: [] },
    });

    expect(linhas).toEqual([]);
  });

  it('orçamento: as linhas fixas (sem os nomes) ficam dentro da meta de 120 tokens', () => {
    const fixas = linhasDasPoliticas({
      fechamento: { conduzirProximoPasso: true },
      geografia: { ligada: true, convitePresencial: true, cidades: ['Campinas'] },
    }).join('\n');
    const semNome = fixas.replace('"Campinas"', '');

    expect(estimarTokens(semNome)).toBeLessThanOrEqual(META_DE_TOKENS);
  });

  it('orçamento: a lista cresce com o número de cidades, e cresce pouco por cidade', () => {
    const cabeTudo = tokensComLista(cidades(CIDADES_DA_MEDIA));
    const cheia = tokensComLista(cidades(CIDADES_CHEIAS));

    expect(cheia).toBeGreaterThan(cabeTudo);
    // Cada nome custa uns poucos tokens: a lista cheia não passa de TOKENS_POR_CIDADE em média.
    expect(cheia / CIDADES_CHEIAS).toBeLessThanOrEqual(TOKENS_POR_CIDADE);
  });

  it('nome de cidade com acento e apóstrofo sai inteiro, dentro das aspas', () => {
    const linhas = linhasDasPoliticas({
      geografia: { ligada: true, convitePresencial: false, cidades: ["Santa Bárbara d'Oeste"] },
    });

    expect(linhas.at(-1)).toContain(`"Santa Bárbara d'Oeste"`);
  });
});
