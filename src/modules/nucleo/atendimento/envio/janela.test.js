/**
 * @file Testes da janela de 24 h (S1-A08): função pura, instante da borda e a do serviço.
 */
import { describe, expect, it } from 'vitest';

import { JANELA_DE_SERVICO_MS } from '../constants.js';
import { janelaAbertaAte, janelaEstaAberta } from './janela.js';
import { janelaDaConversaGravada } from './services/janela.service.js';

const RECEBIDA = new Date('2026-12-01T10:00:00.000Z');

describe('janelaAbertaAte', () => {
  it('é a última mensagem recebida mais 24 h', () => {
    expect(janelaAbertaAte(RECEBIDA)).toEqual(new Date('2026-12-02T10:00:00.000Z'));
    expect(janelaAbertaAte(RECEBIDA.toISOString())).toEqual(new Date('2026-12-02T10:00:00.000Z'));
  });

  it.each([null, undefined, 'lixo'])('sem mensagem recebida (%s) → null', (v) => {
    expect(janelaAbertaAte(v)).toBeNull();
  });
});

describe('janelaEstaAberta', () => {
  const ate = janelaAbertaAte(RECEBIDA);

  it('aberta antes do fim, fechada no instante exato e depois, fechada sem janela', () => {
    expect(janelaEstaAberta(ate, new Date(ate.getTime() - 1))).toBe(true);
    expect(janelaEstaAberta(ate, ate)).toBe(false);
    expect(janelaEstaAberta(ate, new Date(ate.getTime() + 1))).toBe(false);
    expect(janelaEstaAberta(null)).toBe(false);
  });
});

describe('janelaDaConversaGravada', () => {
  it('a coluna já guarda recebida + 24 h: devolve o mesmo instante', () => {
    const expira = new Date(RECEBIDA.getTime() + JANELA_DE_SERVICO_MS);

    expect(janelaDaConversaGravada(expira)).toEqual(expira);
    expect(janelaDaConversaGravada(null)).toBeNull();
  });
});
