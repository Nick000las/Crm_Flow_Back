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

describe('intervalo que cruza a meia-noite', () => {
  const noite = (feriados = []) => ({
    fuso: 'America/Sao_Paulo',
    semana: [{ dia: DIAS_DA_SEMANA.Fri, intervalos: [{ inicio: '22:00', fim: '02:00' }] }],
    feriados,
  });

  it('sexta 23:00 está aberto; sábado 01:00 ainda está (cauda da sexta); sábado 02:00 fecha', () => {
    // 2026-12-04 é sexta; SP = UTC-3
    expect(haHumanoDisponivel(noite(), new Date('2026-12-05T02:00:00Z')).disponivel).toBe(true);
    expect(haHumanoDisponivel(noite(), new Date('2026-12-05T04:00:00Z')).disponivel).toBe(true);

    expect(haHumanoDisponivel(noite(), new Date('2026-12-05T05:00:00Z'))).toEqual({
      disponivel: false,
      proximaAbertura: '2026-12-12T01:00:00.000Z',
    });
  });

  it('quinta 23:00 e sexta 01:00 não abrem: o turno é da sexta', () => {
    expect(haHumanoDisponivel(noite(), new Date('2026-12-04T02:00:00Z')).disponivel).toBe(false);
  });

  it('feriado na sexta fecha o turno que abriria nela; feriado no sábado não corta a cauda', () => {
    const feriadoSexta = noite([{ data: '2026-12-04', nome: 'X' }]);
    const feriadoSabado = noite([{ data: '2026-12-05', nome: 'X' }]);

    expect(haHumanoDisponivel(feriadoSexta, new Date('2026-12-05T02:00:00Z')).disponivel).toBe(
      false,
    );

    // 2026-12-05T03:00Z = sábado 00:00 em SP, ainda dentro do turno aberto na sexta
    expect(haHumanoDisponivel(feriadoSabado, new Date('2026-12-05T03:30:00Z')).disponivel).toBe(
      true,
    );
  });

  it('fim 24:00 vale até a meia-noite e o dia seguinte começa fechado', () => {
    const dia = {
      fuso: 'America/Sao_Paulo',
      semana: [{ dia: DIAS_DA_SEMANA.Wed, intervalos: [{ inicio: '00:00', fim: '24:00' }] }],
      feriados: [],
    };

    expect(haHumanoDisponivel(dia, new Date('2026-12-03T02:59:00Z')).disponivel).toBe(true);
    expect(haHumanoDisponivel(dia, new Date('2026-12-03T03:00:00Z')).disponivel).toBe(false);
  });

  it('início igual ao fim é ignorado', () => {
    const vazio = {
      fuso: 'America/Sao_Paulo',
      semana: [{ dia: DIAS_DA_SEMANA.Wed, intervalos: [{ inicio: '08:00', fim: '08:00' }] }],
      feriados: [],
    };

    expect(haHumanoDisponivel(vazio, new Date('2026-12-02T11:00:00Z')).disponivel).toBe(false);
  });
});

describe('fuso IANA, não offset fixo', () => {
  it('Brasil sem horário de verão hoje, mas o cálculo segue a regra da data: jan/2018 era -02:00', () => {
    const h = horario('America/Sao_Paulo');

    // 2018-01-15 (segunda), horário de verão: 08:00 em SP = 10:00Z (offset -02)
    expect(haHumanoDisponivel(h, new Date('2018-01-15T09:59:00Z')).disponivel).toBe(false);
    expect(haHumanoDisponivel(h, new Date('2018-01-15T10:00:00Z')).disponivel).toBe(true);
    // 2018-07-16 (segunda), sem verão: 08:00 em SP = 11:00Z (offset -03)
    expect(haHumanoDisponivel(h, new Date('2018-07-16T10:59:00Z')).disponivel).toBe(false);
    expect(haHumanoDisponivel(h, new Date('2018-07-16T11:00:00Z')).disponivel).toBe(true);
  });

  it('empresa em outro fuso com verão (Nova York): a mesma hora de parede muda de UTC no ano', () => {
    const h = horario('America/New_York');

    // 2026-07-06 (segunda, EDT -04): 08:00 = 12:00Z; 2026-12-07 (segunda, EST -05): 08:00 = 13:00Z
    expect(haHumanoDisponivel(h, new Date('2026-07-06T12:00:00Z')).disponivel).toBe(true);
    expect(haHumanoDisponivel(h, new Date('2026-12-07T12:00:00Z')).disponivel).toBe(false);
    expect(haHumanoDisponivel(h, new Date('2026-12-07T13:00:00Z')).disponivel).toBe(true);
  });

  it('próxima abertura atravessando a troca de horário usa o offset do dia da abertura', () => {
    // sexta 2026-03-06 20:00 em Nova York (EST); a próxima abertura é segunda 09/03,
    // já em EDT (verão começou em 08/03): 08:00 EDT = 12:00Z
    expect(
      haHumanoDisponivel(horario('America/New_York'), new Date('2026-03-07T01:00:00Z')),
    ).toEqual({
      disponivel: false,
      proximaAbertura: '2026-03-09T12:00:00.000Z',
    });
  });

  it('virada de dia em outro fuso: 02:00Z de quinta ainda é quarta 23:00 em SP (fechado), e 11:00 em Tóquio de quinta (aberto)', () => {
    const agora = new Date('2026-12-03T02:00:00Z');

    expect(haHumanoDisponivel(horario('America/Sao_Paulo'), agora).disponivel).toBe(false);
    expect(haHumanoDisponivel(horario('Asia/Tokyo'), agora).disponivel).toBe(true);

    // 23:00Z de quarta = quinta 08:00 em Tóquio (+9): aberto lá, fechado em SP (20:00)
    expect(
      haHumanoDisponivel(horario('Asia/Tokyo'), new Date('2026-12-02T23:00:00Z')).disponivel,
    ).toBe(true);
  });
});
