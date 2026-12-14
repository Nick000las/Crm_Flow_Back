import { describe, expect, it } from 'vitest';

import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

import { diaCivilNoFuso, fimDoDiaNoFuso } from './index.js';

describe('diaCivilNoFuso', () => {
  it('devolve o dia do fuso, não o do UTC (22h em São Paulo ainda é o mesmo dia)', () => {
    expect(diaCivilNoFuso(new Date('2026-12-11T01:00:00Z'), FUSO_HORARIO_PADRAO)).toBe(
      '2026-12-10',
    );
  });

  it('meia-noite em São Paulo já é o dia seguinte', () => {
    expect(diaCivilNoFuso(new Date('2026-12-11T03:00:00Z'), FUSO_HORARIO_PADRAO)).toBe(
      '2026-12-11',
    );
  });
});

describe('fimDoDiaNoFuso', () => {
  it('é o último milissegundo do dia no fuso (São Paulo, UTC-3)', () => {
    expect(fimDoDiaNoFuso('2030-01-20', FUSO_HORARIO_PADRAO).toISOString()).toBe(
      '2030-01-21T02:59:59.999Z',
    );
  });

  it('acerta o horário de verão (Lisboa no verão é UTC+1, no inverno UTC)', () => {
    expect(fimDoDiaNoFuso('2030-07-15', 'Europe/Lisbon').toISOString()).toBe(
      '2030-07-15T22:59:59.999Z',
    );

    expect(fimDoDiaNoFuso('2030-01-15', 'Europe/Lisbon').toISOString()).toBe(
      '2030-01-15T23:59:59.999Z',
    );
  });

  it('no dia da troca de horário, vale o deslocamento do fim do dia', () => {
    // Nova York adianta o relógio às 2h de 10/03/2030: o fim do dia já é UTC-4.
    expect(fimDoDiaNoFuso('2030-03-10', 'America/New_York').toISOString()).toBe(
      '2030-03-11T03:59:59.999Z',
    );

    // Lisboa adianta em 31/03/2030: o fim do dia é UTC+1.
    expect(fimDoDiaNoFuso('2030-03-31', 'Europe/Lisbon').toISOString()).toBe(
      '2030-03-31T22:59:59.999Z',
    );
  });

  it('cai no mesmo dia civil do fuso', () => {
    expect(diaCivilNoFuso(fimDoDiaNoFuso('2030-03-10', 'America/New_York'), 'America/New_York')).toBe(
      '2030-03-10',
    );
  });
});
