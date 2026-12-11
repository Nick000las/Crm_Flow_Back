import { describe, expect, it } from 'vitest';

import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

import { diaCivilNoFuso } from './index.js';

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
