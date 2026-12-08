import { describe, expect, it } from 'vitest';

import { LIMITES_DE_VENDAS } from './constants.js';
import { interpretarExtras } from './extracao.js';
import { blocoDeVendas } from './pedido.js';
import { linhasDasTags, pedidoDasTags, pessoaAceitaTags, tagsPropostas } from './tags.js';

/** S1-B09 (CRM-05): o modelo só escolhe dentre as tags que o CRM listou ao BOT. */

const SOBRA = 2;
const TAGS = [
  { chave: 'vip', rotulo: 'VIP' },
  { chave: 'atacado', rotulo: 'Cliente de atacado' },
];

describe('pedido ao modelo', () => {
  it('lista as tags com chave e nome e pede o campo `tags` no JSON', () => {
    const bloco = blocoDeVendas({ campos: [], pessoa: null, tags: TAGS });

    expect(bloco).toContain('- vip: VIP');
    expect(bloco).toContain('- atacado: Cliente de atacado');
    expect(bloco).toContain('"tags"');
  });

  it('sem tags: o bloco não fala de tag', () => {
    const bloco = blocoDeVendas({ campos: [], pessoa: null });

    expect(bloco).not.toContain('"tags"');
    expect(linhasDasTags([])).toEqual([]);
    expect(pedidoDasTags([])).toEqual([]);
  });

  it('corta a lista no teto do pedido', () => {
    const muitas = Array.from({ length: LIMITES_DE_VENDAS.TAGS_NO_PEDIDO + 1 }, (_, i) => ({
      chave: `t${i}`,
      rotulo: `T${i}`,
    }));
    const linhas = linhasDasTags(muitas).filter((linha) => linha.startsWith('- '));

    expect(linhas).toHaveLength(LIMITES_DE_VENDAS.TAGS_NO_PEDIDO);
  });
});

describe('tagsPropostas', () => {
  it('casa pela chave ou pelo nome, sem diferenciar maiúscula; fora da lista é descartada', () => {
    expect(tagsPropostas(['VIP', 'cliente de atacado', 'inventada', 'vip'], TAGS)).toEqual([
      'vip',
      'atacado',
    ]);
  });

  it('não é lista, item não é texto ou nada foi oferecido: nenhuma', () => {
    expect(tagsPropostas('vip', TAGS)).toEqual([]);
    expect(tagsPropostas([1, null, { chave: 'vip' }], TAGS)).toEqual([]);
    expect(tagsPropostas(['vip'], [])).toEqual([]);
  });

  it('no máximo `TAGS_POR_RODADA` por rodada', () => {
    const muitas = Array.from({ length: LIMITES_DE_VENDAS.TAGS_POR_RODADA + SOBRA }, (_, i) => ({
      chave: `t${i}`,
      rotulo: `T${i}`,
    }));

    expect(
      tagsPropostas(
        muitas.map((tag) => tag.chave),
        muitas,
      ),
    ).toHaveLength(LIMITES_DE_VENDAS.TAGS_POR_RODADA);
  });

  it('interpretarExtras lê as tags do mesmo JSON da resposta', () => {
    const texto = JSON.stringify({ decisao: 'responder', resposta: 'ok', tags: ['vip'] });

    expect(interpretarExtras(texto, [], TAGS).tags).toEqual(['vip']);
    expect(interpretarExtras(texto, []).tags).toEqual([]);
  });
});

describe('pessoaAceitaTags', () => {
  it('só pessoa ligada que aceita escrita: arquivada e anonimizada ficam de fora', () => {
    expect(pessoaAceitaTags({ situacao: 'ativa' })).toBe(true);
    expect(pessoaAceitaTags({ situacao: null })).toBe(true);
    expect(pessoaAceitaTags({ situacao: 'arquivada' })).toBe(false);
    expect(pessoaAceitaTags({ situacao: 'anonimizada' })).toBe(false);
    expect(pessoaAceitaTags(null)).toBe(false);
  });
});
