import { describe, expect, it } from 'vitest';

import { DIAS_DA_SEMANA } from './constants.js';
import { haHumanoDisponivel } from './horario.js';

const { Mon: SEG, Tue: TER, Wed: QUA, Thu: QUI, Fri: SEX } = DIAS_DA_SEMANA;
const SEG_A_SEX = [SEG, TER, QUA, QUI, SEX].map((dia) => ({
  dia,
  intervalos: [
    { inicio: '08:00', fim: '12:00' },
    { inicio: '14:00', fim: '18:00' },
  ],
}));

/** @param {string} [fuso] */
const horario = (fuso = 'America/Sao_Paulo', feriados = []) => ({
  fuso,
  semana: SEG_A_SEX,
  feriados,
});

describe('haHumanoDisponivel', () => {
  it('sem horário cadastrado: disponível, sem promessa de retorno', () => {
    expect(haHumanoDisponivel(null)).toEqual({ disponivel: true, proximaAbertura: null });
  });

  it('dentro do intervalo (quarta 2026-12-02, 10:00 em SP = 13:00Z)', () => {
    expect(haHumanoDisponivel(horario(), new Date('2026-12-02T13:00:00Z'))).toEqual({
      disponivel: true,
      proximaAbertura: null,
    });
  });

  it('intervalo é [início, fim): 08:00 abre, 12:00 já fechou', () => {
    expect(haHumanoDisponivel(horario(), new Date('2026-12-02T11:00:00Z')).disponivel).toBe(true);

    expect(haHumanoDisponivel(horario(), new Date('2026-12-02T15:00:00Z'))).toEqual({
      disponivel: false,
      proximaAbertura: '2026-12-02T17:00:00.000Z',
    });
  });

  it('fora do expediente à noite: próxima abertura no dia útil seguinte', () => {
    // quinta 20:00 em SP
    expect(haHumanoDisponivel(horario(), new Date('2026-12-03T23:00:00Z'))).toEqual({
      disponivel: false,
      proximaAbertura: '2026-12-04T11:00:00.000Z',
    });
  });

  it('fim de semana: próxima abertura na segunda', () => {
    // sábado 10:00 em SP
    expect(haHumanoDisponivel(horario(), new Date('2026-12-05T13:00:00Z'))).toEqual({
      disponivel: false,
      proximaAbertura: '2026-12-07T11:00:00.000Z',
    });
  });

  it('feriado fecha o dia todo e a abertura pula para o próximo dia útil', () => {
    const comFeriado = horario('America/Sao_Paulo', [{ data: '2026-12-02', nome: 'Feriado' }]);

    expect(haHumanoDisponivel(comFeriado, new Date('2026-12-02T13:00:00Z'))).toEqual({
      disponivel: false,
      proximaAbertura: '2026-12-03T11:00:00.000Z',
    });
  });

  it('usa o fuso do horário, não o do servidor: 11:00Z é 07:00 em SP e 07:00 em Manaus (-4)', () => {
    const agora = new Date('2026-12-02T11:00:00Z');

    expect(haHumanoDisponivel(horario('America/Sao_Paulo'), agora).disponivel).toBe(true);
    expect(haHumanoDisponivel(horario('America/Manaus'), agora).disponivel).toBe(false);

    expect(haHumanoDisponivel(horario('America/Manaus'), agora).proximaAbertura).toBe(
      '2026-12-02T12:00:00.000Z',
    );
  });

  it('virada de dia: 01:30Z de terça ainda é segunda à noite em SP; de feriado na terça não vale', () => {
    const comFeriadoNaTerca = horario('America/Sao_Paulo', [{ data: '2026-12-01', nome: 'X' }]);
    // 2026-12-01T01:30Z = segunda 30/11 22:30 em SP (fechado), e a data local não é o feriado
    const resultado = haHumanoDisponivel(comFeriadoNaTerca, new Date('2026-12-01T01:30:00Z'));

    expect(resultado.disponivel).toBe(false);
    // terça 01/12 é feriado: abre na quarta 08:00 SP
    expect(resultado.proximaAbertura).toBe('2026-12-02T11:00:00.000Z');
  });

  it('virada de dia: feriado cadastrado vale pela data no fuso, não em UTC', () => {
    // segunda 30/11 21:00 em SP = 2026-12-01T00:00Z; feriado em 30/11 deve fechar
    const feriado = horario('America/Sao_Paulo', [{ data: '2026-11-30', nome: 'X' }]);

    expect(haHumanoDisponivel(feriado, new Date('2026-11-30T13:00:00Z')).disponivel).toBe(false);
  });

  it('semana sem intervalos: nunca disponível e sem próxima abertura', () => {
    expect(
      haHumanoDisponivel({ fuso: 'America/Sao_Paulo', semana: [], feriados: [] }, new Date()),
    ).toEqual({ disponivel: false, proximaAbertura: null });
  });
});
