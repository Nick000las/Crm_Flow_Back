/* eslint-disable no-magic-numbers -- tabela de casos dos limiares */
import { describe, expect, it } from 'vitest';

import {
  classificarDisponibilidade,
  classificarTaxa,
  disponibilidadeDoDia,
  estadoDaManutencao,
  estadoGeral,
  estadoPublicado,
  medicaoAtrasada,
} from './calculo.js';
import {
  ESTADO_COMPONENTE as E,
  ESTADO_INCIDENTE,
  ESTADO_MANUTENCAO,
  LIMIARES,
  TEMPOS_STATUS,
  TIPO_INCIDENTE,
} from './constants.js';

const AGORA = new Date('2026-12-11T12:00:00Z');
const HORA_MS = 3_600_000;
const em = (horas) => new Date(AGORA.getTime() + horas * HORA_MS);
const LENTO = LIMIARES.LATENCIA_LENTA_MS + 1;
const NO_LIMITE = LIMIARES.LATENCIA_LENTA_MS;
const RAPIDO = 120;

describe('classificarDisponibilidade (API, banco, fila)', () => {
  it.each([
    // ok, latência, falhas anteriores seguidas, esperado
    [true, RAPIDO, 0, E.OPERACIONAL],
    [true, NO_LIMITE, 0, E.OPERACIONAL],
    [true, LENTO, 0, E.DEGRADADO],
    [true, RAPIDO, 2, E.OPERACIONAL],
    [false, null, 0, E.DEGRADADO],
    [false, null, 1, E.DEGRADADO],
    [false, null, 2, E.FORA],
    [false, null, 5, E.FORA],
  ])('ok=%s latência=%s anteriores=%i → %s', (ok, latenciaMs, falhasAnteriores, esperado) => {
    expect(classificarDisponibilidade({ ok, latenciaMs, falhasAnteriores })).toBe(esperado);
  });
});

describe('classificarTaxa (WhatsApp e IA, 15 minutos)', () => {
  it.each([
    // sucessos, erros, esperado
    [0, 0, E.OPERACIONAL],
    [0, LIMIARES.AMOSTRA_MINIMA - 1, E.OPERACIONAL],
    [95, 5, E.OPERACIONAL],
    [94, 6, E.DEGRADADO],
    [75, 25, E.DEGRADADO],
    [74, 26, E.PARCIAL],
    [10, 90, E.PARCIAL],
    [9, 91, E.FORA],
    [0, 100, E.FORA],
  ])('%i sucessos e %i erros → %s', (sucessos, erros, esperado) => {
    expect(classificarTaxa({ sucessos, erros })).toBe(esperado);
  });
});

describe('estadoDaManutencao', () => {
  const janela = { inicioPrevisto: em(1), fimPrevisto: em(3) };

  it.each([
    [ESTADO_MANUTENCAO.AGENDADA, AGORA, ESTADO_MANUTENCAO.AGENDADA],
    [ESTADO_MANUTENCAO.AGENDADA, em(1), ESTADO_MANUTENCAO.EM_ANDAMENTO],
    [ESTADO_MANUTENCAO.AGENDADA, em(3), ESTADO_MANUTENCAO.CONCLUIDA],
    [ESTADO_MANUTENCAO.EM_ANDAMENTO, em(2), ESTADO_MANUTENCAO.EM_ANDAMENTO],
    [ESTADO_MANUTENCAO.CONCLUIDA, em(2), ESTADO_MANUTENCAO.CONCLUIDA],
  ])('%s às %s → %s', (estado, agora, esperado) => {
    expect(estadoDaManutencao({ estado, ...janela }, agora)).toBe(esperado);
  });
});

describe('estadoPublicado', () => {
  const incidente = (impacto, estado = ESTADO_INCIDENTE.INVESTIGANDO, componentes = ['api']) => ({
    tipo: TIPO_INCIDENTE.INCIDENTE,
    impacto,
    estado,
    componentes,
  });
  const manutencao = (inicio, fim, componentes = ['api']) => ({
    tipo: TIPO_INCIDENTE.MANUTENCAO,
    impacto: E.MANUTENCAO,
    estado: ESTADO_MANUTENCAO.AGENDADA,
    componentes,
    inicioPrevisto: em(inicio),
    fimPrevisto: em(fim),
  });

  it('sem incidente, vale o automático', () => {
    expect(estadoPublicado('api', E.DEGRADADO, [], AGORA)).toBe(E.DEGRADADO);
  });

  it('incidente aberto sobrepõe o automático, para melhor ou pior', () => {
    expect(estadoPublicado('api', E.OPERACIONAL, [incidente(E.FORA)], AGORA)).toBe(E.FORA);
    expect(estadoPublicado('api', E.FORA, [incidente(E.PARCIAL)], AGORA)).toBe(E.PARCIAL);
  });

  it('com dois incidentes no componente, vale o pior', () => {
    expect(
      estadoPublicado('api', E.OPERACIONAL, [incidente(E.DEGRADADO), incidente(E.FORA)], AGORA),
    ).toBe(E.FORA);
  });

  it('incidente resolvido ou de outro componente não conta', () => {
    const lista = [
      incidente(E.FORA, ESTADO_INCIDENTE.RESOLVIDO),
      incidente(E.FORA, ESTADO_INCIDENTE.INVESTIGANDO, ['banco']),
    ];

    expect(estadoPublicado('api', E.OPERACIONAL, lista, AGORA)).toBe(E.OPERACIONAL);
  });

  it('manutenção em andamento vira manutenção; agendada ainda não', () => {
    expect(estadoPublicado('api', E.FORA, [manutencao(-1, 1)], AGORA)).toBe(E.MANUTENCAO);
    expect(estadoPublicado('api', E.OPERACIONAL, [manutencao(1, 2)], AGORA)).toBe(E.OPERACIONAL);
  });

  it('incidente aberto vale sobre a manutenção', () => {
    expect(
      estadoPublicado('api', E.OPERACIONAL, [manutencao(-1, 1), incidente(E.PARCIAL)], AGORA),
    ).toBe(E.PARCIAL);
  });
});

describe('estadoGeral', () => {
  it('o pior dos componentes', () => {
    expect(estadoGeral([E.OPERACIONAL, E.PARCIAL, E.DEGRADADO])).toBe(E.PARCIAL);
    expect(estadoGeral([E.OPERACIONAL, E.MANUTENCAO])).toBe(E.MANUTENCAO);
    expect(estadoGeral([])).toBe(E.OPERACIONAL);
  });
});

describe('disponibilidadeDoDia', () => {
  it.each([
    // medidos, operacionais, em manutenção, esperado (%)
    [1440, 1440, 0, 100],
    [1440, 1426, 0, 99.03],
    [1440, 1380, 60, 100],
    [1440, 0, 0, 0],
    [0, 0, 0, null],
    [60, 0, 60, null],
  ])('%i medidos, %i operacionais, %i em manutenção → %s', (medidos, operacionais, manutencao, esperado) => {
    expect(disponibilidadeDoDia({ medidos, operacionais, manutencao })).toBe(esperado);
  });
});

describe('medicaoAtrasada', () => {
  const LIMITE = TEMPOS_STATUS.MEDICAO_ATRASADA_MS;

  it.each([
    ['sem checagem gravada', null, true],
    ['checada agora', AGORA, false],
    ['no limite', new Date(AGORA.getTime() - LIMITE), false],
    ['passou do limite', new Date(AGORA.getTime() - LIMITE - 1), true],
  ])('%s → %s', (_caso, ultimoMinuto, esperado) => {
    expect(medicaoAtrasada(ultimoMinuto, AGORA)).toBe(esperado);
  });
});
