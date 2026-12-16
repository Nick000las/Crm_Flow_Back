import { describe, expect, it } from 'vitest';

import {
  diasDoPeriodo,
  diasEntre,
  diaValido,
  periodoPadrao,
  segundos,
  serieDaHora,
  serieDoDia,
  taxa,
  tempoMedido,
} from './calculo.js';
import { metricasQuerySchema } from './schemas/metricas.schema.js';

const TRINTA = 30;
const TRES = 3;
const VINTE_E_QUATRO = 24;
const DOIS = 2;
const CINCO = 5;
const SETENTA = 70;
const ARREDONDADO = 61.3;
const BRUTO = 61.26;
const UM_TERCO = 0.333;
const CANAL = '00000000-0000-4000-8000-000000000001';

describe('período', () => {
  it('o padrão são os últimos 30 dias terminando hoje, atravessando mês e ano', () => {
    expect(periodoPadrao('2026-01-10')).toEqual({ de: '2025-12-12', ate: '2026-01-10' });
    expect(diasDoPeriodo('2025-12-12', '2026-01-10')).toBe(TRINTA);
  });

  it('a série de dias não tem buraco e inclui as duas pontas (ano bissexto)', () => {
    expect(diasEntre('2028-02-28', '2028-03-01')).toEqual([
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
    ]);

    expect(diasEntre('2026-05-01', '2026-05-01')).toHaveLength(1);
  });

  it('reconhece dia que não existe', () => {
    expect(diaValido('2026-02-29')).toBe(false);
    expect(diaValido('2028-02-29')).toBe(true);
  });
});

describe('taxas e tempos', () => {
  it('taxa sem base é null, não zero', () => {
    expect(taxa(0, 0)).toBeNull();
    expect(taxa(1, TRES)).toBe(UM_TERCO);
  });

  it('tempo sem amostra não inventa mediana', () => {
    expect(tempoMedido({ amostra: 0, mediana: CINCO, media: CINCO })).toEqual({
      amostra: 0,
      medianaSegundos: null,
      mediaSegundos: null,
    });

    expect(tempoMedido(undefined).amostra).toBe(0);

    expect(tempoMedido({ amostra: DOIS, mediana: BRUTO, media: SETENTA })).toEqual({
      amostra: DOIS,
      medianaSegundos: ARREDONDADO,
      mediaSegundos: SETENTA,
    });

    expect(segundos(null)).toBeNull();
  });

  it('séries por dia e por hora preenchem com zero', () => {
    const dias = serieDoDia(
      ['2026-05-01', '2026-05-02'],
      [{ data: '2026-05-02', conversas: TRES, mensagens: 0 }],
      [{ data: '2026-05-01', mensagens: 1 }],
    );

    expect(dias).toEqual([
      { data: '2026-05-01', conversas: 0, mensagensRecebidas: 1 },
      { data: '2026-05-02', conversas: TRES, mensagensRecebidas: 0 },
    ]);

    const horas = serieDaHora([{ hora: TRES, conversas: DOIS }], [{ hora: 0, mensagens: 1 }]);

    expect(horas).toHaveLength(VINTE_E_QUATRO);
    expect(horas[TRES].conversas).toBe(DOIS);
    expect(horas[0].mensagensRecebidas).toBe(1);
  });
});

describe('consulta', () => {
  it('sem nada é válido (padrão)', () => {
    expect(metricasQuerySchema.safeParse({}).success).toBe(true);
  });

  it('aceita período e canal', () => {
    expect(
      metricasQuerySchema.safeParse({ de: '2026-05-01', ate: '2026-05-31', canalId: CANAL })
        .success,
    ).toBe(true);
  });

  it.each([
    [{ de: '2026-05-01' }],
    [{ ate: '2026-05-01' }],
    [{ de: '2026-05-10', ate: '2026-05-01' }],
    [{ de: '2026-02-30', ate: '2026-03-01' }],
    [{ de: '2025-01-01', ate: '2026-12-31' }],
    [{ de: '2026-05-01', ate: '2026-05-02', canalId: 'x' }],
    [{ de: '2026-05-01', ate: '2026-05-02', extra: '1' }],
  ])('recusa %j', (consulta) => {
    expect(metricasQuerySchema.safeParse(consulta).success).toBe(false);
  });
});
