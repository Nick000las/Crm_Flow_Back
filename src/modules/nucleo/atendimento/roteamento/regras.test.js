/* eslint-disable no-magic-numbers -- cargas e limites de fixture */
import { describe, expect, it } from 'vitest';

import { MOTIVOS_DO_ROTEAMENTO } from './constants.js';
import {
  decidirDestino,
  disponivelAgora,
  escolherNaFila,
  limiteEfetivo,
  podeReceber,
  temVaga,
} from './regras.js';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';

/** @param {Partial<import('./regras.js').Candidato>} extra */
const candidato = (extra) => ({
  usuarioId: A,
  disponivel: true,
  limite: null,
  abertas: 0,
  ultimaAtribuicaoEm: null,
  membro: true,
  ...extra,
});

const ABERTO = { dentroDoHorario: true, limitePadrao: null };

describe('limite e vaga (S3-C03, EQP-04)', () => {
  it('o limite próprio vence o padrão; sem os dois, sem limite', () => {
    expect(limiteEfetivo({ limite: 2 }, 5)).toBe(2);
    expect(limiteEfetivo({ limite: null }, 5)).toBe(5);
    expect(limiteEfetivo({ limite: null }, null)).toBeNull();
  });

  it('cabe enquanto as abertas são menos que o limite; sem limite, sempre', () => {
    expect(temVaga({ abertas: 2 }, 3)).toBe(true);
    expect(temVaga({ abertas: 3 }, 3)).toBe(false);
    expect(temVaga({ abertas: 9 }, 3)).toBe(false);
    expect(temVaga({ abertas: 999 }, null)).toBe(true);
  });
});

describe('presença (S3-C01: marca manual e horário)', () => {
  it('disponível só com a marca E dentro do horário', () => {
    expect(disponivelAgora({ disponivel: true }, true)).toBe(true);
    expect(disponivelAgora({ disponivel: false }, true)).toBe(false);
    expect(disponivelAgora({ disponivel: true }, false)).toBe(false);
  });

  it('pode receber: disponível e com vaga', () => {
    expect(podeReceber(candidato({ abertas: 1 }), { ...ABERTO, limitePadrao: 2 })).toBe(true);
    expect(podeReceber(candidato({ abertas: 2 }), { ...ABERTO, limitePadrao: 2 })).toBe(false);
    expect(podeReceber(candidato({ disponivel: false }), ABERTO)).toBe(false);
  });
});

describe('escolha justa na fila', () => {
  it('o de menos conversas abertas', () => {
    const escolhido = escolherNaFila(
      [
        candidato({ usuarioId: A, abertas: 3 }),
        candidato({ usuarioId: B, abertas: 1 }),
        candidato({ usuarioId: C, abertas: 2 }),
      ],
      ABERTO,
    );

    expect(escolhido?.usuarioId).toBe(B);
  });

  it('empate: quem recebeu há mais tempo (nunca recebeu vem antes); depois o menor id', () => {
    expect(
      escolherNaFila(
        [
          candidato({ usuarioId: A, ultimaAtribuicaoEm: '2030-01-01T10:00:00Z' }),
          candidato({ usuarioId: B, ultimaAtribuicaoEm: '2030-01-01T09:00:00Z' }),
        ],
        ABERTO,
      )?.usuarioId,
    ).toBe(B);

    expect(
      escolherNaFila(
        [
          candidato({ usuarioId: B, ultimaAtribuicaoEm: '2030-01-01T09:00:00Z' }),
          candidato({ usuarioId: C, ultimaAtribuicaoEm: null }),
        ],
        ABERTO,
      )?.usuarioId,
    ).toBe(C);

    expect(
      escolherNaFila([candidato({ usuarioId: C }), candidato({ usuarioId: A })], ABERTO)?.usuarioId,
    ).toBe(A);
  });

  it('pula ausente e quem está no limite; ninguém apto: null', () => {
    const candidatos = [
      candidato({ usuarioId: A, disponivel: false }),
      candidato({ usuarioId: B, abertas: 2, limite: 2 }),
    ];

    expect(escolherNaFila(candidatos, ABERTO)).toBeNull();
    expect(escolherNaFila([], ABERTO)).toBeNull();
  });

  it('fora do horário ninguém recebe, nem quem marcou disponível', () => {
    expect(
      escolherNaFila([candidato({})], { dentroDoHorario: false, limitePadrao: null }),
    ).toBeNull();
  });

  it('não muda a lista recebida', () => {
    const candidatos = [candidato({ usuarioId: B, abertas: 2 }), candidato({ usuarioId: A })];

    escolherNaFila(candidatos, ABERTO);

    expect(candidatos.map((item) => item.usuarioId)).toEqual([B, A]);
  });
});

describe('decidirDestino (TRA-08)', () => {
  it('carteira disponível e com vaga: vai para ela, mesmo com fila mais leve', () => {
    expect(
      decidirDestino({
        carteiraId: A,
        candidatos: [
          candidato({ usuarioId: A, abertas: 5, membro: false }),
          candidato({ usuarioId: B, abertas: 0 }),
        ],
        ...ABERTO,
      }),
    ).toEqual({ usuarioId: A, motivo: MOTIVOS_DO_ROTEAMENTO.CARTEIRA });
  });

  it('carteira ausente: cai para a fila', () => {
    expect(
      decidirDestino({
        carteiraId: A,
        candidatos: [candidato({ usuarioId: A, disponivel: false }), candidato({ usuarioId: B })],
        ...ABERTO,
      }),
    ).toEqual({ usuarioId: B, motivo: MOTIVOS_DO_ROTEAMENTO.FILA });
  });

  it('carteira no limite e a fila toda no limite: fica sem dono', () => {
    expect(
      decidirDestino({
        carteiraId: A,
        candidatos: [
          candidato({ usuarioId: A, abertas: 3 }),
          candidato({ usuarioId: B, abertas: 9 }),
        ],
        dentroDoHorario: true,
        limitePadrao: 3,
      }),
    ).toEqual({ usuarioId: null, motivo: MOTIVOS_DO_ROTEAMENTO.SEM_DISPONIVEL });
  });

  it('carteira que não é da fila não entra na distribuição da fila', () => {
    expect(
      decidirDestino({
        carteiraId: A,
        candidatos: [candidato({ usuarioId: A, disponivel: false, membro: false })],
        ...ABERTO,
      }),
    ).toEqual({ usuarioId: null, motivo: MOTIVOS_DO_ROTEAMENTO.SEM_DISPONIVEL });

    expect(
      decidirDestino({
        carteiraId: null,
        candidatos: [candidato({ usuarioId: A, membro: false })],
        ...ABERTO,
      }),
    ).toEqual({ usuarioId: null, motivo: MOTIVOS_DO_ROTEAMENTO.SEM_DISPONIVEL });
  });

  it('carteira que não está entre os candidatos (inativa, sem papel): vai para a fila', () => {
    expect(
      decidirDestino({ carteiraId: C, candidatos: [candidato({ usuarioId: B })], ...ABERTO }),
    ).toEqual({ usuarioId: B, motivo: MOTIVOS_DO_ROTEAMENTO.FILA });
  });

  it('fora do horário: ninguém, nem a carteira', () => {
    expect(
      decidirDestino({
        carteiraId: A,
        candidatos: [candidato({ usuarioId: A }), candidato({ usuarioId: B })],
        dentroDoHorario: false,
        limitePadrao: null,
      }),
    ).toEqual({ usuarioId: null, motivo: MOTIVOS_DO_ROTEAMENTO.SEM_DISPONIVEL });
  });
});
