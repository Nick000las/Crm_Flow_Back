import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  ehGestao,
  operadoresPerderamAcesso,
  podeVerConversa,
  publicoDaConversa,
  quemPerdeuAcesso,
} from './visibilidade.js';

const a = randomUUID();
const b = randomUUID();

describe('visibilidade da conversa (EQP-06)', () => {
  it('gestão é DONO e MASTER (D-C12-3)', () => {
    expect(ehGestao('DONO')).toBe(true);
    expect(ehGestao('MASTER')).toBe(true);
    expect(ehGestao('OPERADOR')).toBe(false);
    expect(ehGestao('BOT')).toBe(false);
  });

  it('gestão vê tudo; OPERADOR vê as suas e as sem dono', () => {
    expect(podeVerConversa({ papel: 'DONO', usuarioId: a }, { responsavelId: b })).toBe(true);
    expect(podeVerConversa({ papel: 'MASTER', usuarioId: a }, { responsavelId: b })).toBe(true);
    expect(podeVerConversa({ papel: 'OPERADOR', usuarioId: a }, { responsavelId: a })).toBe(true);

    expect(podeVerConversa({ papel: 'OPERADOR', usuarioId: a }, { responsavelId: null })).toBe(
      true,
    );

    expect(podeVerConversa({ papel: 'OPERADOR', usuarioId: a }, { responsavelId: b })).toBe(false);
    expect(podeVerConversa({ papel: 'BOT', usuarioId: a }, { responsavelId: null })).toBe(false);
  });

  it('público: gestão + responsável, ou gestão + operadores quando sem dono', () => {
    expect(publicoDaConversa({ responsavelId: a })).toEqual({
      gestao: true,
      usuarioId: a,
      operadores: false,
    });

    expect(publicoDaConversa({ responsavelId: null })).toEqual({
      gestao: true,
      usuarioId: null,
      operadores: true,
    });
  });

  it('na transferência, só quem tinha a conversa e a viu ir para outro perde o acesso', () => {
    expect(quemPerdeuAcesso({ responsavelAnteriorId: a, responsavelId: b })).toBe(a);
    expect(quemPerdeuAcesso({ responsavelAnteriorId: a, responsavelId: a })).toBeNull();
    expect(quemPerdeuAcesso({ responsavelAnteriorId: a, responsavelId: null })).toBeNull();
    expect(quemPerdeuAcesso({ responsavelAnteriorId: undefined, responsavelId: b })).toBeNull();
  });

  it('da fila para B: os outros operadores perdem o acesso; de volta à fila ou de A para B, não', () => {
    expect(operadoresPerderamAcesso({ responsavelAnteriorId: null, responsavelId: b })).toBe(true);
    expect(operadoresPerderamAcesso({ responsavelId: b })).toBe(true);
    expect(operadoresPerderamAcesso({ responsavelAnteriorId: a, responsavelId: b })).toBe(false);
    expect(operadoresPerderamAcesso({ responsavelAnteriorId: a, responsavelId: null })).toBe(false);
    expect(operadoresPerderamAcesso({ responsavelId: null })).toBe(false);
  });
});
