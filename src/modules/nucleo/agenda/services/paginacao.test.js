/* eslint-disable no-magic-numbers -- páginas e totais literais nos casos */
import { describe, expect, it } from 'vitest';

import { deslocamentoDaPagina, montarPagina } from './paginacao.js';

describe('paginação da agenda', () => {
  it('usa o total das linhas e formata cada uma', () => {
    const linhas = [{ id: 1, total: 7 }];

    expect(montarPagina(linhas, { pagina: 2, porPagina: 5 }, (l) => l.id)).toEqual({
      itens: [1],
      total: 7,
      pagina: 2,
      porPagina: 5,
    });
  });

  it('página vazia tem total zero', () => {
    expect(montarPagina([], { pagina: 1, porPagina: 5 }, (l) => l).total).toBe(0);
  });

  it('o deslocamento começa em zero na página 1', () => {
    expect(deslocamentoDaPagina({ pagina: 1, porPagina: 20 })).toBe(0);
    expect(deslocamentoDaPagina({ pagina: 3, porPagina: 20 })).toBe(40);
  });
});
