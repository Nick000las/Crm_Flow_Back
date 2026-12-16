/* eslint-disable no-magic-numbers -- casos puros usam minutos e datas literais para ler como uma agenda */
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  eventoReservaCancelada,
  eventoReservaCriada,
  eventoReservaRemarcada,
} from './eventos-da-agenda.js';
import { lerInstante } from './fuso.js';
import { avaliarHorario } from './horarios-livres.js';

/**
 * S2-B02 (C14), sem banco: `avaliarHorario` (o horário pedido e o motivo da recusa),
 * `lerInstante` (o horário que vem de fora, no fuso do tenant) e os eventos do C1.
 */

const SP = 'America/Sao_Paulo';
// Segunda, 02/03/2026, 09:00 em São Paulo.
const AGORA = '2026-03-02T12:00:00Z';
const UTEIS = [1, 2, 3, 4, 5].map((diaSemana) => ({
  diaSemana,
  inicioMinutos: 540,
  fimMinutos: 1080,
}));

const base = (extra = {}) => ({
  fuso: SP,
  agora: AGORA,
  servico: { duracaoMinutos: 30, intervaloMinutos: 10 },
  expediente: UTEIS,
  bloqueios: [],
  agendamentos: [],
  regra: { antecedenciaMinimaMinutos: 0, antecedenciaMaximaDias: 90, limitePorDia: null },
  ...extra,
});

describe('avaliarHorario', () => {
  it('livre: devolve início, fim (sem o intervalo) e o dia local', () => {
    expect(avaliarHorario(base({ inicio: '2026-03-03T17:00:00Z' }))).toEqual({
      livre: true,
      inicio: '2026-03-03T17:00:00.000Z',
      fim: '2026-03-03T17:30:00.000Z',
      data: '2026-03-03',
    });
  });

  it.each([
    ['passado', '2026-03-02T11:00:00Z', {}],
    [
      'antecedencia_minima',
      '2026-03-02T13:00:00Z',
      { regra: { antecedenciaMinimaMinutos: 120, antecedenciaMaximaDias: 90, limitePorDia: null } },
    ],
    [
      'antecedencia_maxima',
      '2026-03-20T13:00:00Z',
      { regra: { antecedenciaMinimaMinutos: 0, antecedenciaMaximaDias: 7, limitePorDia: null } },
    ],
    ['fora_do_expediente', '2026-03-07T13:00:00Z', {}], // sábado
    ['fora_do_expediente', '2026-03-03T20:45:00Z', {}], // 17:45 local termina 18:15
    [
      'bloqueado',
      '2026-03-03T17:00:00Z',
      { bloqueios: [{ inicio: '2026-03-03T17:20:00Z', fim: '2026-03-03T18:00:00Z' }] },
    ],
    [
      'ocupado',
      '2026-03-03T17:35:00Z',
      {
        agendamentos: [
          { inicio: '2026-03-03T17:00:00Z', fim: '2026-03-03T17:30:00Z', intervaloMinutos: 10 },
        ],
      },
    ],
    [
      'ocupado',
      '2026-03-03T16:30:00Z', // o intervalo DESTE (16:30-17:00 +10) invade o de 17:00
      { agendamentos: [{ inicio: '2026-03-03T17:00:00Z', fim: '2026-03-03T17:30:00Z' }] },
    ],
    [
      'limite_do_dia',
      '2026-03-03T19:00:00Z',
      {
        regra: { antecedenciaMinimaMinutos: 0, antecedenciaMaximaDias: 90, limitePorDia: 1 },
        agendamentos: [{ inicio: '2026-03-03T12:00:00Z', fim: '2026-03-03T12:30:00Z' }],
      },
    ],
  ])('%s', (motivo, inicio, extra) => {
    expect(avaliarHorario(base({ inicio, ...extra }))).toEqual({ livre: false, motivo });
  });

  it('encostar na borda do bloqueio ou do intervalo de outro não atrapalha', () => {
    const extra = {
      bloqueios: [{ inicio: '2026-03-03T18:00:00Z', fim: '2026-03-03T19:00:00Z' }],
      agendamentos: [
        { inicio: '2026-03-03T16:00:00Z', fim: '2026-03-03T16:30:00Z', intervaloMinutos: 10 },
      ],
    };

    // 16:40-17:10 (+10 até 17:20): depois do intervalo do outro, antes do bloqueio das 18:00.
    expect(avaliarHorario(base({ inicio: '2026-03-03T16:40:00Z', ...extra })).livre).toBe(true);
    // 17:30-18:00: termina quando o bloqueio começa.
    expect(avaliarHorario(base({ inicio: '2026-03-03T17:30:00Z', ...extra })).livre).toBe(true);
  });

  it('ocupado de fora (Google Calendar, S2-B04) recusa a reserva, mas não conta no limite', () => {
    const regra = { antecedenciaMinimaMinutos: 0, antecedenciaMaximaDias: 90, limitePorDia: 1 };
    const doGoogle = [{ inicio: '2026-03-03T17:00:00Z', fim: '2026-03-03T18:00:00Z' }];

    // 14:15 local (17:15Z) cai dentro do evento do Google: ocupado.
    expect(
      avaliarHorario(base({ inicio: '2026-03-03T17:15:00Z', regra, ocupacoes: doGoogle })),
    ).toEqual({ livre: false, motivo: 'ocupado' });

    // Mesmo com limite 1 por dia, o evento externo não consome o limite: 15:00 local está livre.
    expect(
      avaliarHorario(base({ inicio: '2026-03-03T18:00:00Z', regra, ocupacoes: doGoogle })).livre,
    ).toBe(true);
  });

  it('limite por dia conta o dia LOCAL: 22:00 local do dia anterior não conta', () => {
    const regra = { antecedenciaMinimaMinutos: 0, antecedenciaMaximaDias: 90, limitePorDia: 1 };
    const turnoDaNoite = [{ diaSemana: 2, inicioMinutos: 0, fimMinutos: 1440 }];

    // 03/03 22:00 local = 04/03 01:00Z: é do dia 03 local, não do 04.
    expect(
      avaliarHorario(
        base({
          inicio: '2026-03-04T00:00:00Z',
          regra,
          expediente: turnoDaNoite,
          agendamentos: [{ inicio: '2026-03-04T01:00:00Z', fim: '2026-03-04T01:30:00Z' }],
        }),
      ),
    ).toEqual({ livre: false, motivo: 'limite_do_dia' });
  });

  it('horário de verão: 09:00 local continua 09:00 (Nova York, depois de 08/03/2026)', () => {
    const ny = { fuso: 'America/New_York', agora: '2026-03-01T00:00:00Z' };

    expect(avaliarHorario(base({ ...ny, inicio: '2026-03-06T14:00:00Z' })).livre).toBe(true);
    expect(avaliarHorario(base({ ...ny, inicio: '2026-03-10T13:00:00Z' })).livre).toBe(true);

    expect(avaliarHorario(base({ ...ny, inicio: '2026-03-10T12:30:00Z' }))).toEqual({
      livre: false,
      motivo: 'fora_do_expediente',
    });
  });
});

describe('lerInstante', () => {
  it('hora local no fuso do tenant, dia local, ISO com fuso, Date e ms', () => {
    expect(lerInstante('2026-03-03T14:00', SP)).toBe(Date.parse('2026-03-03T17:00:00Z'));

    expect(lerInstante('2026-03-03T14:00:00', 'Asia/Tokyo')).toBe(
      Date.parse('2026-03-03T05:00:00Z'),
    );

    expect(lerInstante('2026-03-03', SP)).toBe(Date.parse('2026-03-03T03:00:00Z'));

    expect(lerInstante('2026-03-03T14:00:00-03:00', 'Asia/Tokyo')).toBe(
      Date.parse('2026-03-03T17:00:00Z'),
    );

    expect(lerInstante('2026-03-03T17:00:00.000Z', SP)).toBe(Date.parse('2026-03-03T17:00:00Z'));

    expect(lerInstante(new Date('2026-03-03T17:00:00Z'), SP)).toBe(
      Date.parse('2026-03-03T17:00:00Z'),
    );

    expect(lerInstante(0, SP)).toBe(0);
  });

  it.each([
    'amanhã às 10',
    '2026-02-30T10:00',
    '2026-03-03T24:00',
    '2026-03-03T10:60',
    '2026-03-03T10:00:30',
    '03/03/2026 10:00',
    '2026-03-03 10:00',
    null,
    {},
  ])('recusa %j', (valor) => {
    expect(lerInstante(/** @type {any} */ (valor), SP)).toBeNull();
  });

  it('hora que não existe no salto do horário de verão é null', () => {
    expect(lerInstante('2026-03-08T02:30', 'America/New_York')).toBeNull();
  });
});

describe('eventos da agenda (C1)', () => {
  const linha = {
    id: randomUUID(),
    recurso_id: randomUUID(),
    servico_id: null,
    pessoa_id: randomUUID(),
    inicio: new Date('2026-03-03T17:00:00Z'),
    fim: new Date('2026-03-03T17:30:00Z'),
    ocupado_ate: new Date('2026-03-03T17:40:00Z'),
    estado: 'confirmada',
    expira_em: null,
    origem: 'bot',
    chave_idempotencia: 'bot:x',
    criado_por_id: null,
    confirmada_em: new Date(),
    cancelada_em: null,
    cancelada_por_id: null,
    motivo_cancelamento: null,
    created_at: new Date(),
    updated_at: new Date(),
  };

  it('criada: só ids, códigos e instantes; chave estável; sem o vazio', () => {
    const evento = eventoReservaCriada(linha);

    expect(evento).toEqual({
      tipo: 'agenda.reserva_criada',
      reservaId: linha.id,
      chave: `agenda.reserva_criada:${linha.id}`,
      payload: {
        versao: '1',
        reservaId: linha.id,
        recursoId: linha.recurso_id,
        pessoaId: linha.pessoa_id,
        inicio: '2026-03-03T17:00:00.000Z',
        fim: '2026-03-03T17:30:00.000Z',
        estado: 'confirmada',
        origem: 'bot',
      },
    });

    expect(Object.values(evento.payload).every((valor) => typeof valor === 'string')).toBe(true);
  });

  it('remarcada leva o instante novo na chave; cancelada leva o motivo', () => {
    const remarcada = eventoReservaRemarcada(linha, {
      inicio: new Date('2026-03-03T16:00:00Z'),
      fim: new Date('2026-03-03T16:30:00Z'),
    });

    expect(remarcada.chave).toBe(`agenda.reserva_remarcada:${linha.id}:2026-03-03T17:00:00.000Z`);
    expect(remarcada.payload.inicioAnterior).toBe('2026-03-03T16:00:00.000Z');

    const cancelada = eventoReservaCancelada({
      ...linha,
      estado: 'cancelada',
      motivo_cancelamento: 'expirada',
      cancelada_em: new Date(),
    });

    expect(cancelada.payload.motivo).toBe('expirada');
  });

  it('payload fora do schema é erro de programação (lança)', () => {
    expect(() => eventoReservaCriada({ ...linha, origem: 'cliente' })).toThrow();
  });
});
