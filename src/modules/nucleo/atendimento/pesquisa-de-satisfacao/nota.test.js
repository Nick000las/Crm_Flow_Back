import { describe, expect, it } from 'vitest';

import { configuracaoDoValor, PADRAO_DA_PESQUISA, pesquisaSchema } from './configuracao.js';
import { PRAZOS_DA_PESQUISA, SITUACAO_EXPIRADA, SITUACOES_DA_PESQUISA } from './constants.js';
import { notaDaMensagem, resumoDoPeriodo, situacaoVisivel } from './nota.js';
import { NOTA, TESTE } from './testes/constants.js';

describe('notaDaMensagem (S2-F04)', () => {
  it.each([
    ['1', 1],
    ['5', NOTA.CINCO],
    [' 3 ', NOTA.TRES],
    ['4.', NOTA.QUATRO],
    ['5!', NOTA.CINCO],
    ['nota 4', NOTA.QUATRO],
    ['Nota 2', NOTA.DOIS],
    ['NOTA: 5', NOTA.CINCO],
    ['nota4', NOTA.QUATRO],
    ['4️⃣', NOTA.QUATRO],
  ])('"%s" é a nota %i', (texto, nota) => {
    expect(notaDaMensagem(texto)).toBe(nota);
  });

  it.each([
    '0',
    '6',
    '45',
    '4 estrelas',
    'nota 4, mas demorou',
    'quero 2 unidades',
    'sim',
    '',
    '4/5',
    '-3',
    '3.5',
    'nota',
  ])('"%s" não é nota (segue para o atendimento)', (texto) => {
    expect(notaDaMensagem(texto)).toBeNull();
  });

  it('o que não é texto não é nota', () => {
    expect(notaDaMensagem(null)).toBeNull();
    expect(notaDaMensagem(NOTA.QUATRO)).toBeNull();
  });
});

describe('situacaoVisivel', () => {
  const agora = new Date('2026-12-16T12:00:00Z');

  it('a aberta dentro do prazo continua aberta; vencida aparece expirada', () => {
    const recente = new Date(agora.getTime() - TESTE.UM_SEGUNDO_MS);
    const antiga = new Date(agora.getTime() - PRAZOS_DA_PESQUISA.RESPOSTA_MS);

    expect(situacaoVisivel({ situacao: 'aberta', enviadaEm: recente }, agora)).toBe(
      SITUACOES_DA_PESQUISA.ABERTA,
    );

    expect(situacaoVisivel({ situacao: 'aberta', enviadaEm: antiga }, agora)).toBe(
      SITUACAO_EXPIRADA,
    );

    expect(situacaoVisivel({ situacao: 'respondida', enviadaEm: antiga }, agora)).toBe(
      SITUACOES_DA_PESQUISA.RESPONDIDA,
    );
  });
});

describe('resumoDoPeriodo', () => {
  it('média com uma casa, taxa de resposta e distribuição de 1 a 5', () => {
    expect(
      resumoDoPeriodo({
        enviadas: TESTE.ENVIADAS,
        porNota: { [NOTA.CINCO]: NOTA.DOIS, [NOTA.QUATRO]: 1 },
      }),
    ).toEqual({
      enviadas: TESTE.ENVIADAS,
      respondidas: TESTE.RESPONDIDAS,
      media: TESTE.MEDIA,
      taxaDeResposta: TESTE.TAXA,
      distribuicao: {
        1: 0,
        [NOTA.DOIS]: 0,
        [NOTA.TRES]: 0,
        [NOTA.QUATRO]: 1,
        [NOTA.CINCO]: NOTA.DOIS,
      },
    });
  });

  it('sem envio: média e taxa nulas', () => {
    expect(resumoDoPeriodo({ enviadas: 0, porNota: {} })).toMatchObject({
      respondidas: 0,
      media: null,
      taxaDeResposta: null,
    });
  });
});

describe('configuração', () => {
  it('nasce desligada, e o valor fora do esquema cai no padrão', () => {
    expect(PADRAO_DA_PESQUISA.ativo).toBe(false);
    expect(pesquisaSchema.safeParse(PADRAO_DA_PESQUISA).success).toBe(true);
    expect(configuracaoDoValor({ ativo: 'sim' })).toEqual(PADRAO_DA_PESQUISA);
    expect(configuracaoDoValor({ ativo: true, texto: 'curto' })).toEqual(PADRAO_DA_PESQUISA);
  });
});
