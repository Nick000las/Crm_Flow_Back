/* eslint-disable no-magic-numbers -- datas e prazos de exemplo */
import { describe, expect, it } from 'vitest';

import { somarMinutosAbertos } from '../conhecimento/horario.js';
import { contaNoPrazo, deveReencaminhar, prazosDaEspera } from './regras.js';

/** Segunda a sexta, 09:00 às 18:00, em São Paulo (UTC-3). */
const comercial = {
  fuso: 'America/Sao_Paulo',
  semana: [1, 2, 3, 4, 5].map((dia) => ({ dia, intervalos: [{ inicio: '09:00', fim: '18:00' }] })),
  feriados: [],
};
const em = (iso) => new Date(iso);
const somar = (horario, inicio, minutos) =>
  somarMinutosAbertos(horario, em(inicio), minutos)?.toISOString() ?? null;

describe('somarMinutosAbertos', () => {
  it('sem horário cadastrado conta minutos corridos', () => {
    expect(somar(null, '2026-12-05T23:50:00Z', 30)).toBe('2026-12-06T00:20:00.000Z');
  });

  it('dentro do expediente soma direto', () => {
    // sexta, 10:00 local
    expect(somar(comercial, '2026-12-04T13:00:00Z', 30)).toBe('2026-12-04T13:30:00.000Z');
  });

  it('atravessa a noite e o fim de semana', () => {
    // sexta 17:50 local + 30 min: 10 na sexta, 20 na segunda a partir de 09:00
    expect(somar(comercial, '2026-12-04T20:50:00Z', 30)).toBe('2026-12-07T12:20:00.000Z');
  });

  it('mensagem fora do horário só começa a contar na abertura', () => {
    // sábado
    expect(somar(comercial, '2026-12-05T15:00:00Z', 15)).toBe('2026-12-07T12:15:00.000Z');
  });

  it('feriado não conta', () => {
    const comFeriado = { ...comercial, feriados: [{ data: '2026-12-07', nome: 'x' }] };

    expect(somar(comFeriado, '2026-12-05T15:00:00Z', 15)).toBe('2026-12-08T12:15:00.000Z');
  });

  it('turno que cruza a meia-noite não conta em dobro', () => {
    const noturno = {
      fuso: 'UTC',
      semana: [5, 6].map((dia) => ({ dia, intervalos: [{ inicio: '22:00', fim: '02:00' }] })),
      feriados: [],
    };

    expect(somar(noturno, '2026-12-04T23:00:00Z', 120)).toBe('2026-12-05T01:00:00.000Z');
    expect(somar(noturno, '2026-12-05T01:30:00Z', 60)).toBe('2026-12-05T22:30:00.000Z');
  });

  it('horário que nunca abre devolve null', () => {
    expect(somar({ fuso: 'UTC', semana: [], feriados: [] }, '2026-12-04T00:00:00Z', 5)).toBeNull();
  });
});

const config = {
  prazoMinutos: 60,
  ativoDesde: em('2026-12-01T00:00:00Z'),
  reencaminhar: true,
  maxReencaminhamentos: 2,
  reencaminharDesde: em('2026-12-01T00:00:00Z'),
};
const espera = {
  conversaId: 'c',
  desde: em('2026-12-04T13:00:00Z'),
  responsavelId: 'ana',
  atribuidaEm: null,
  reencaminhamentos: 0,
  anteriores: [],
};
const agora = em('2026-12-04T14:00:00Z');

describe('prazo e reencaminhamento', () => {
  it('perto é 80% do prazo', () => {
    const { pertoEm, prazoEm } = prazosDaEspera(comercial, espera.desde, 60);

    expect([pertoEm?.toISOString(), prazoEm?.toISOString()]).toEqual([
      '2026-12-04T13:48:00.000Z',
      '2026-12-04T14:00:00.000Z',
    ]);
  });

  it('espera anterior a ligar não conta', () => {
    expect(contaNoPrazo({ desde: em('2026-11-30T23:00:00Z') }, config)).toBe(false);
    expect(contaNoPrazo(espera, { ...config, prazoMinutos: null })).toBe(false);
  });

  it('reencaminha no prazo vencido', () => {
    expect(deveReencaminhar(espera, config, comercial, agora)).toBe(true);
  });

  it.each([
    ['desligado', {}, { reencaminhar: false }],
    ['sem dono', { responsavelId: null }, {}],
    ['no máximo', { reencaminhamentos: 2 }, {}],
    ['dono acabou de receber', { atribuidaEm: em('2026-12-04T13:30:00Z') }, {}],
    ['ligado agora há pouco', {}, { reencaminharDesde: em('2026-12-04T13:30:00Z') }],
  ])('não reencaminha: %s', (_nome, daEspera, daConfig) => {
    expect(
      deveReencaminhar({ ...espera, ...daEspera }, { ...config, ...daConfig }, comercial, agora),
    ).toBe(false);
  });
});
