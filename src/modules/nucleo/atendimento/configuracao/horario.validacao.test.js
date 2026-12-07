/* eslint-disable no-magic-numbers -- datas e horas de fixture */
import { describe, expect, it } from 'vitest';

import { validarFeriados, validarSemana } from './horario.validacao.js';

const dia = (n, ...intervalos) => ({
  dia: n,
  intervalos: intervalos.map(([inicio, fim]) => ({ inicio, fim })),
});

describe('validarSemana', () => {
  it('devolve intervalos planos ordenados por dia e início', () => {
    expect(
      validarSemana([dia(2, ['14:00', '18:00'], ['08:00', '12:00']), dia(1, ['09:00', '17:00'])]),
    ).toEqual([
      { dia: 1, inicio: '09:00', fim: '17:00' },
      { dia: 2, inicio: '08:00', fim: '12:00' },
      { dia: 2, inicio: '14:00', fim: '18:00' },
    ]);
  });

  it('aceita cruzar a meia-noite e 24:00', () => {
    expect(() =>
      validarSemana([dia(5, ['22:00', '02:00']), dia(1, ['00:00', '24:00'])]),
    ).not.toThrow();
  });

  it.each([
    ['dia fora de 0 a 6', [dia(7, ['08:00', '12:00'])]],
    ['dia repetido', [dia(1, ['08:00', '12:00']), dia(1, ['14:00', '18:00'])]],
    ['hora inválida', [dia(1, ['8:00', '12:00'])]],
    ['início 24:00', [dia(1, ['24:00', '12:00'])]],
    ['fim igual ao início', [dia(1, ['08:00', '08:00'])]],
    ['sobreposição', [dia(1, ['08:00', '12:00'], ['11:00', '15:00'])]],
    [
      'cauda da véspera sobrepõe o dia seguinte',
      [dia(5, ['22:00', '03:00']), dia(6, ['02:00', '08:00'])],
    ],
    [
      'mais de 6 intervalos no dia',
      [
        dia(
          1,
          ...Array.from({ length: 7 }, (_, i) => [
            `${String(i * 3).padStart(2, '0')}:00`,
            `${String(i * 3 + 1).padStart(2, '0')}:00`,
          ]),
        ),
      ],
    ],
  ])('recusa %s com 400', (_nome, semana) => {
    expect(() => validarSemana(semana)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('turno que termina às 02:00 e o do dia seguinte que abre às 02:00 não se sobrepõem', () => {
    expect(() =>
      validarSemana([dia(5, ['22:00', '02:00']), dia(6, ['02:00', '08:00'])]),
    ).not.toThrow();
  });

  it('sábado cruzando para domingo é checado (6 -> 0) e sobreposição é recusada', () => {
    expect(() => validarSemana([dia(6, ['22:00', '03:00']), dia(0, ['01:00', '05:00'])])).toThrow(
      expect.objectContaining({ statusCode: 400 }),
    );
  });
});

describe('validarSemana: fim 00:00 (integração da onda 6)', () => {
  it('sábado até 00:00 e domingo a partir de 00:00 não se sobrepõem', () => {
    expect(() =>
      validarSemana([dia(0, ['00:00', '06:00']), dia(6, ['18:00', '00:00'])]),
    ).not.toThrow();
  });

  it('qualquer dia até 00:00 e o seguinte a partir de 00:00, em qualquer ordem', () => {
    expect(() =>
      validarSemana([dia(2, ['20:00', '00:00']), dia(3, ['00:00', '08:00'])]),
    ).not.toThrow();

    expect(() =>
      validarSemana([dia(3, ['00:00', '08:00']), dia(2, ['20:00', '00:00'])]),
    ).not.toThrow();
  });

  it('cauda real que invade o dia seguinte continua recusada', () => {
    expect(() => validarSemana([dia(0, ['00:00', '06:00']), dia(6, ['18:00', '01:00'])])).toThrow();
  });
});

describe('validarFeriados', () => {
  it('normaliza o nome', () => {
    expect(validarFeriados([{ data: '2026-12-25', nome: '  Natal ', repetir: true }])).toEqual([
      { data: '2026-12-25', nome: 'Natal', repetir: true },
    ]);
  });

  it.each([
    ['data impossível', [{ data: '2026-02-30', nome: 'X', repetir: false }]],
    [
      'data repetida',
      [
        { data: '2026-12-25', nome: 'X', repetir: false },
        { data: '2026-12-25', nome: 'Y', repetir: true },
      ],
    ],
    ['nome vazio', [{ data: '2026-12-25', nome: '  ', repetir: false }]],
    ['nome longo', [{ data: '2026-12-25', nome: 'x'.repeat(81), repetir: false }]],
    [
      'mais de 60',
      Array.from({ length: 61 }, (_, i) => ({
        data: `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
        nome: 'X',
        repetir: false,
      })),
    ],
  ])('recusa %s com 400', (_nome, feriados) => {
    expect(() => validarFeriados(feriados)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});
