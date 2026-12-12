/* eslint-disable no-magic-numbers -- a tabela de casos usa minutos e horas literais (9 * 60 = 09:00) para ser lida como um expediente */
import { describe, expect, it } from 'vitest';

import { calcularHorariosLivres } from './horarios-livres.js';

/**
 * Horários livres (S2-B01): função pura, sem banco. As datas de 2026: 9 de março é segunda-feira
 * (dia 1); em São Paulo (UTC-3, sem horário de verão) 09:00 local é 12:00Z. Nova York muda para
 * o horário de verão em 8 de março (02:00 não existe) e volta em 1º de novembro (01:00 repete).
 */

const SP = 'America/Sao_Paulo';
const SEGUNDA = 1;
const TERCA = 2;
const DOMINGO = 0;
const SEM_LIMITE = {
  antecedenciaMinimaMinutos: 0,
  antecedenciaMaximaDias: null,
  limitePorDia: null,
};
const MUITO_ANTES = '2026-01-01T00:00:00Z';

const manha = [{ diaSemana: SEGUNDA, inicioMinutos: 9 * 60, fimMinutos: 12 * 60 }];

function horarios(entrada) {
  return calcularHorariosLivres({
    fuso: SP,
    agora: MUITO_ANTES,
    regra: SEM_LIMITE,
    servico: { duracaoMinutos: 60 },
    expediente: manha,
    janela: { inicio: '2026-03-09T00:00:00Z', fim: '2026-03-10T00:00:00Z' },
    ...entrada,
  });
}

const inicios = (lista) => lista.map((item) => item.inicio);

describe('calcularHorariosLivres', () => {
  it('lê o expediente no relógio local e devolve UTC com o dia local', () => {
    const lista = horarios({});

    expect(inicios(lista)).toEqual([
      '2026-03-09T12:00:00.000Z',
      '2026-03-09T13:00:00.000Z',
      '2026-03-09T14:00:00.000Z',
    ]);

    expect(lista[0]).toEqual({
      inicio: '2026-03-09T12:00:00.000Z',
      fim: '2026-03-09T13:00:00.000Z',
      data: '2026-03-09',
    });
  });

  it('aceita Date, ISO e milissegundos, e o passo muda a grade', () => {
    const lista = horarios({
      janela: { inicio: new Date('2026-03-09T12:00:00Z'), fim: Date.parse('2026-03-09T15:00:00Z') },
      passoMinutos: 30,
    });

    expect(inicios(lista)).toEqual([
      '2026-03-09T12:00:00.000Z',
      '2026-03-09T12:30:00.000Z',
      '2026-03-09T13:00:00.000Z',
      '2026-03-09T13:30:00.000Z',
      '2026-03-09T14:00:00.000Z',
    ]);
  });

  it('só oferece horário que cabe inteiro na janela', () => {
    const lista = horarios({
      janela: { inicio: '2026-03-09T12:30:00Z', fim: '2026-03-09T14:30:00Z' },
      passoMinutos: 30,
    });

    expect(inicios(lista)).toEqual([
      '2026-03-09T12:30:00.000Z',
      '2026-03-09T13:00:00.000Z',
      '2026-03-09T13:30:00.000Z',
    ]);
  });

  it('respeita vários turnos no mesmo dia (almoço) e ignora outros dias da semana', () => {
    const lista = horarios({
      expediente: [
        { diaSemana: SEGUNDA, inicioMinutos: 9 * 60, fimMinutos: 10 * 60 },
        { diaSemana: SEGUNDA, inicioMinutos: 14 * 60, fimMinutos: 15 * 60 },
        { diaSemana: TERCA, inicioMinutos: 9 * 60, fimMinutos: 12 * 60 },
      ],
    });

    expect(inicios(lista)).toEqual(['2026-03-09T12:00:00.000Z', '2026-03-09T17:00:00.000Z']);
  });

  it('sem expediente não há horário', () => {
    expect(horarios({ expediente: [] })).toEqual([]);
  });

  describe('bloqueios', () => {
    it('tira o que encosta no bloqueio, mas não o que só toca a borda', () => {
      const lista = horarios({
        bloqueios: [{ inicio: '2026-03-09T13:30:00Z', fim: '2026-03-09T14:00:00Z' }],
      });

      // 10:00-11:00 local cruza o bloqueio de 10:30-11:00; 11:00 começa onde ele termina.
      expect(inicios(lista)).toEqual(['2026-03-09T12:00:00.000Z', '2026-03-09T14:00:00.000Z']);
    });

    it('um bloqueio de férias de vários dias cobre todos os dias', () => {
      const lista = horarios({
        janela: { inicio: '2026-03-09T00:00:00Z', fim: '2026-03-17T00:00:00Z' },
        expediente: [
          { diaSemana: SEGUNDA, inicioMinutos: 9 * 60, fimMinutos: 10 * 60 },
          { diaSemana: TERCA, inicioMinutos: 9 * 60, fimMinutos: 10 * 60 },
        ],
        bloqueios: [{ inicio: '2026-03-09T00:00:00Z', fim: '2026-03-14T00:00:00Z' }],
      });

      expect(inicios(lista)).toEqual(
        ['2026-03-16T12:00:00.000Z', '2026-03-17T12:00:00.000Z'].slice(0, 1),
      );
    });
  });

  describe('intervalo e agendamentos', () => {
    it('o intervalo do serviço vale depois do atendimento, antes do próximo agendamento', () => {
      const lista = horarios({
        servico: { duracaoMinutos: 60, intervaloMinutos: 30 },
        agendamentos: [{ inicio: '2026-03-09T13:00:00Z', fim: '2026-03-09T14:00:00Z' }],
      });

      // 09:00-10:00 + 30 min de folga invade o agendamento das 10:00; 11:00 sai logo depois dele.
      expect(inicios(lista)).toEqual(['2026-03-09T14:00:00.000Z']);
    });

    it('o intervalo do agendamento existente também empurra o próximo horário', () => {
      const lista = horarios({
        agendamentos: [
          { inicio: '2026-03-09T13:00:00Z', fim: '2026-03-09T14:00:00Z', intervaloMinutos: 15 },
        ],
        passoMinutos: 15,
        janela: { inicio: '2026-03-09T14:00:00Z', fim: '2026-03-09T16:00:00Z' },
        servico: { duracaoMinutos: 30 },
      });

      expect(inicios(lista)[0]).toBe('2026-03-09T14:15:00.000Z');
    });

    it('agendamento exatamente no horário o tira; ocupação externa também', () => {
      const lista = horarios({
        agendamentos: [{ inicio: '2026-03-09T12:00:00Z', fim: '2026-03-09T13:00:00Z' }],
        ocupacoes: [{ inicio: '2026-03-09T14:00:00Z', fim: '2026-03-09T14:30:00Z' }],
      });

      expect(inicios(lista)).toEqual(['2026-03-09T13:00:00.000Z']);
    });
  });

  describe('antecedência (AG-06)', () => {
    it('a mínima conta a partir de agora, no início do atendimento', () => {
      const lista = horarios({
        agora: '2026-03-09T11:30:00Z',
        regra: { ...SEM_LIMITE, antecedenciaMinimaMinutos: 90 },
      });

      // Agora + 90 min = 13:00Z (10:00 local): o das 09:00 já não vale.
      expect(inicios(lista)).toEqual(['2026-03-09T13:00:00.000Z', '2026-03-09T14:00:00.000Z']);
    });

    it('a máxima corta o que passa de agora + N dias', () => {
      const lista = horarios({
        agora: '2026-03-09T12:00:00Z',
        janela: { inicio: '2026-03-09T00:00:00Z', fim: '2026-03-18T00:00:00Z' },
        expediente: [{ diaSemana: SEGUNDA, inicioMinutos: 9 * 60, fimMinutos: 10 * 60 }],
        regra: { ...SEM_LIMITE, antecedenciaMaximaDias: 7 },
      });

      // Hoje (09:00 local) e a próxima segunda, exatamente 7 dias depois, valem.
      expect(inicios(lista)).toEqual(['2026-03-09T12:00:00.000Z', '2026-03-16T12:00:00.000Z']);
    });

    it('sem regra vale o padrão do sistema (90 dias à frente)', () => {
      const entrada = {
        fuso: SP,
        servico: { duracaoMinutos: 60 },
        expediente: manha,
        janela: { inicio: '2026-03-09T00:00:00Z', fim: '2026-03-10T00:00:00Z' },
      };

      expect(calcularHorariosLivres({ ...entrada, agora: '2026-03-08T00:00:00Z' })).toHaveLength(3);
      expect(calcularHorariosLivres({ ...entrada, agora: '2025-11-01T00:00:00Z' })).toEqual([]);
    });
  });

  describe('limite de agendamentos por dia (AG-06)', () => {
    const duasSegundas = {
      janela: { inicio: '2026-03-09T00:00:00Z', fim: '2026-03-17T00:00:00Z' },
      expediente: [{ diaSemana: SEGUNDA, inicioMinutos: 9 * 60, fimMinutos: 10 * 60 }],
    };

    it('o dia que bateu o limite some; os outros continuam', () => {
      const lista = horarios({
        ...duasSegundas,
        regra: { ...SEM_LIMITE, limitePorDia: 2 },
        agendamentos: [
          { inicio: '2026-03-09T15:00:00Z', fim: '2026-03-09T16:00:00Z' },
          { inicio: '2026-03-09T17:00:00Z', fim: '2026-03-09T18:00:00Z' },
          { inicio: '2026-03-16T15:00:00Z', fim: '2026-03-16T16:00:00Z' },
        ],
      });

      expect(inicios(lista)).toEqual(['2026-03-16T12:00:00.000Z']);
    });

    it('o dia do limite é o dia local, não o dia em UTC', () => {
      // 22:30 de segunda em São Paulo já é terça (01:30) em UTC.
      const lista = horarios({
        ...duasSegundas,
        expediente: [
          { diaSemana: SEGUNDA, inicioMinutos: 9 * 60, fimMinutos: 10 * 60 },
          { diaSemana: TERCA, inicioMinutos: 9 * 60, fimMinutos: 10 * 60 },
        ],
        regra: { ...SEM_LIMITE, limitePorDia: 1 },
        agendamentos: [{ inicio: '2026-03-10T01:30:00Z', fim: '2026-03-10T02:30:00Z' }],
      });

      expect(inicios(lista)).toEqual(
        ['2026-03-10T12:00:00.000Z', '2026-03-16T12:00:00.000Z', '2026-03-17T12:00:00.000Z'].slice(
          0,
          2,
        ),
      );

      expect(lista.map((item) => item.data)).toEqual(['2026-03-10', '2026-03-16']);
    });

    it('ocupação externa ocupa o horário, mas não conta no limite', () => {
      const lista = horarios({
        regra: { ...SEM_LIMITE, limitePorDia: 1 },
        ocupacoes: [{ inicio: '2026-03-09T12:00:00Z', fim: '2026-03-09T13:00:00Z' }],
      });

      expect(inicios(lista)).toEqual(['2026-03-09T13:00:00.000Z', '2026-03-09T14:00:00.000Z']);
    });
  });

  describe('fusos e viradas de dia', () => {
    it('expediente até 24:00 termina na meia-noite local, que já é o dia seguinte em UTC', () => {
      const lista = horarios({
        expediente: [{ diaSemana: SEGUNDA, inicioMinutos: 22 * 60, fimMinutos: 24 * 60 }],
        janela: { inicio: '2026-03-09T00:00:00Z', fim: '2026-03-11T00:00:00Z' },
      });

      expect(inicios(lista)).toEqual(['2026-03-10T01:00:00.000Z', '2026-03-10T02:00:00.000Z']);
      expect(lista.map((item) => item.data)).toEqual(['2026-03-09', '2026-03-09']);
      expect(lista[1].fim).toBe('2026-03-10T03:00:00.000Z');
    });

    it('madrugada cadastrada no dia seguinte continua o turno da noite', () => {
      const lista = horarios({
        expediente: [
          { diaSemana: SEGUNDA, inicioMinutos: 23 * 60, fimMinutos: 24 * 60 },
          { diaSemana: TERCA, inicioMinutos: 0, fimMinutos: 60 },
        ],
        janela: { inicio: '2026-03-09T00:00:00Z', fim: '2026-03-11T00:00:00Z' },
      });

      // 23:00-00:00 e 00:00-01:00 locais viram dois horários seguidos, em dias locais distintos.
      expect(lista.map((item) => [item.inicio, item.data])).toEqual([
        ['2026-03-10T02:00:00.000Z', '2026-03-09'],
        ['2026-03-10T03:00:00.000Z', '2026-03-10'],
      ]);
    });

    it('fuso a leste de UTC: o dia local começa antes do dia em UTC', () => {
      const lista = calcularHorariosLivres({
        fuso: 'Asia/Tokyo',
        agora: MUITO_ANTES,
        regra: SEM_LIMITE,
        servico: { duracaoMinutos: 60 },
        expediente: [{ diaSemana: SEGUNDA, inicioMinutos: 8 * 60, fimMinutos: 10 * 60 }],
        janela: { inicio: '2026-03-08T00:00:00Z', fim: '2026-03-09T12:00:00Z' },
      });

      // 08:00 em Tóquio de segunda (9/3) é 23:00Z de domingo (8/3).
      expect(lista.map((item) => [item.inicio, item.data])).toEqual([
        ['2026-03-08T23:00:00.000Z', '2026-03-09'],
        ['2026-03-09T00:00:00.000Z', '2026-03-09'],
      ]);
    });

    it('início do horário de verão: a hora que não existe não gera horário', () => {
      const entrada = {
        fuso: 'America/New_York',
        agora: MUITO_ANTES,
        regra: SEM_LIMITE,
        servico: { duracaoMinutos: 60 },
        janela: { inicio: '2026-03-08T00:00:00Z', fim: '2026-03-09T00:00:00Z' },
      };
      const noite = calcularHorariosLivres({
        ...entrada,
        expediente: [{ diaSemana: DOMINGO, inicioMinutos: 60, fimMinutos: 4 * 60 }],
      });

      // 01:00 EST (06:00Z) e 03:00 EDT (07:00Z): entre os dois o relógio saltou uma hora.
      expect(inicios(noite)).toEqual(['2026-03-08T06:00:00.000Z', '2026-03-08T07:00:00.000Z']);

      const naLacuna = calcularHorariosLivres({
        ...entrada,
        expediente: [{ diaSemana: DOMINGO, inicioMinutos: 2 * 60 + 30, fimMinutos: 4 * 60 }],
      });

      expect(naLacuna).toEqual([]);
    });

    it('fim do horário de verão: a hora repetida existe duas vezes no relógio real', () => {
      const lista = calcularHorariosLivres({
        fuso: 'America/New_York',
        agora: MUITO_ANTES,
        regra: SEM_LIMITE,
        servico: { duracaoMinutos: 60 },
        expediente: [{ diaSemana: DOMINGO, inicioMinutos: 0, fimMinutos: 3 * 60 }],
        janela: { inicio: '2026-11-01T00:00:00Z', fim: '2026-11-02T00:00:00Z' },
      });

      // 00:00 EDT até 03:00 EST são 4 horas reais, sem duplicata nem buraco.
      expect(inicios(lista)).toEqual([
        '2026-11-01T04:00:00.000Z',
        '2026-11-01T05:00:00.000Z',
        '2026-11-01T06:00:00.000Z',
        '2026-11-01T07:00:00.000Z',
      ]);
    });
  });

  describe('entrada inválida', () => {
    it.each([
      [
        'janela invertida',
        { janela: { inicio: '2026-03-10T00:00:00Z', fim: '2026-03-09T00:00:00Z' } },
      ],
      ['duração zero', { servico: { duracaoMinutos: 0 } }],
      ['duração fracionada', { servico: { duracaoMinutos: 30.5 } }],
      ['intervalo negativo', { servico: { duracaoMinutos: 30, intervaloMinutos: -5 } }],
      ['passo abaixo do mínimo', { passoMinutos: 1 }],
      ['instante inválido', { agora: 'ontem' }],
      [
        'bloqueio que termina antes de começar',
        { bloqueios: [{ inicio: '2026-03-09T13:00:00Z', fim: '2026-03-09T12:00:00Z' }] },
      ],
      ['fuso que não existe', { fuso: 'Marte/Olimpo' }],
    ])('%s lança RangeError', (_nome, entrada) => {
      expect(() => horarios(entrada)).toThrow(RangeError);
    });
  });
});
