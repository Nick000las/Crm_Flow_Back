import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { escreverCursorDoHistorico, lerCursorDoHistorico } from './cursor.js';

const POSICAO = {
  instante: '2026-01-05T10:00:00.123456Z',
  id: '00000000-0000-4000-8000-00000000000a',
};

describe('cursor da linha do tempo (E04)', () => {
  it('ida e volta: a posição (instante com microssegundos e id) é preservada', () => {
    const cursor = escreverCursorDoHistorico(POSICAO, 'atividade');

    expect(lerCursorDoHistorico(cursor, 'atividade')).toEqual(POSICAO);
  });

  it('sem cursor: primeira página', () => {
    expect(lerCursorDoHistorico(undefined, null)).toBeNull();
  });

  it('cursor de outro filtro é recusado; sem filtro vale o cursor de "todos"', () => {
    const cursor = escreverCursorDoHistorico(POSICAO, 'atividade');

    expect(() => lerCursorDoHistorico(cursor, null)).toThrow('Cursor inválido');

    expect(() =>
      lerCursorDoHistorico(escreverCursorDoHistorico(POSICAO, null), null),
    ).not.toThrow();
  });

  it('cursor ilegível ou com instante fora do formato: recusado', () => {
    expect(() => lerCursorDoHistorico('nao-e-base64-json', null)).toThrow('Cursor inválido');

    const forjado = Buffer.from(
      JSON.stringify({ t: '2026-01-05', i: POSICAO.id, f: '*' }),
    ).toString('base64url');

    expect(() => lerCursorDoHistorico(forjado, null)).toThrow('Cursor inválido');
  });
});
