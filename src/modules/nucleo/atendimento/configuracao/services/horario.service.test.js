/* eslint-disable no-magic-numbers -- datas e horas de fixture */
/**
 * @file Testes da regra de edição do horário e dos feriados, com o adapter mockado.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  lerFusoDoTenant,
  lerHorarioGravado,
  substituirFeriados,
  substituirHorarioSemanal,
} from '#modules/nucleo/atendimento/conhecimento/adapters/horario.repository.js';
import { invalidarContextoDoNegocio } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';

import {
  definirFeriados,
  definirHorarioSemanal,
  obterHorarioParaEdicao,
} from './horario.service.js';

vi.mock('#modules/nucleo/atendimento/conhecimento/adapters/horario.repository.js', () => ({
  lerFusoDoTenant: vi.fn(),
  lerHorarioGravado: vi.fn(),
  substituirFeriados: vi.fn(),
  substituirHorarioSemanal: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/conhecimento/contexto.publico.js', () => ({
  invalidarContextoDoNegocio: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';

beforeEach(() => {
  vi.clearAllMocks();
  lerFusoDoTenant.mockResolvedValue('America/Manaus');

  lerHorarioGravado.mockResolvedValue({
    intervalos: [
      { dia: 1, inicio: '08:00', fim: '12:00' },
      { dia: 1, inicio: '14:00', fim: '18:00' },
    ],
    feriados: [{ id: 'f1', data: '2026-12-25', nome: 'Natal', repetir: true }],
    atualizadoEm: null,
  });
});

describe('obterHorarioParaEdicao', () => {
  it('agrupa por dia, traz o fuso da empresa e os limites', async () => {
    const saida = await obterHorarioParaEdicao(TENANT);

    expect(saida.fuso).toBe('America/Manaus');

    expect(saida.semana).toEqual([
      {
        dia: 1,
        intervalos: [
          { inicio: '08:00', fim: '12:00' },
          { inicio: '14:00', fim: '18:00' },
        ],
      },
    ]);

    expect(saida.feriados).toHaveLength(1);
    expect(saida.limites).toMatchObject({ feriados: 60, intervalosPorDia: 6 });
  });

  it('tenant sem fuso gravado: America/Sao_Paulo', async () => {
    lerFusoDoTenant.mockResolvedValue(null);

    expect((await obterHorarioParaEdicao(TENANT)).fuso).toBe('America/Sao_Paulo');
  });
});

describe('definirHorarioSemanal', () => {
  it('valida, grava e invalida o cache depois da gravação', async () => {
    const ordem = [];

    substituirHorarioSemanal.mockImplementation(async () => ordem.push('gravou'));
    invalidarContextoDoNegocio.mockImplementation(async () => ordem.push('invalidou'));

    await definirHorarioSemanal(TENANT, {
      semana: [{ dia: 5, intervalos: [{ inicio: '22:00', fim: '02:00' }] }],
    });

    expect(substituirHorarioSemanal).toHaveBeenCalledWith(TENANT, [
      { dia: 5, inicio: '22:00', fim: '02:00' },
    ]);

    expect(ordem).toEqual(['gravou', 'invalidou']);
  });

  it('semana inválida: 400, nada gravado e cache intacto', async () => {
    await expect(
      definirHorarioSemanal(TENANT, {
        semana: [{ dia: 1, intervalos: [{ inicio: '08:00', fim: '08:00' }] }],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(substituirHorarioSemanal).not.toHaveBeenCalled();
    expect(invalidarContextoDoNegocio).not.toHaveBeenCalled();
  });
});

describe('definirFeriados', () => {
  it('grava a lista normalizada e invalida o cache', async () => {
    await definirFeriados(TENANT, {
      feriados: [{ data: '2026-12-25', nome: ' Natal ', repetir: true }],
    });

    expect(substituirFeriados).toHaveBeenCalledWith(TENANT, [
      { data: '2026-12-25', nome: 'Natal', repetir: true },
    ]);

    expect(invalidarContextoDoNegocio).toHaveBeenCalledWith(TENANT);
  });

  it('data inexistente: 400 e nada gravado', async () => {
    await expect(
      definirFeriados(TENANT, { feriados: [{ data: '2026-02-30', nome: 'X', repetir: false }] }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(substituirFeriados).not.toHaveBeenCalled();
  });
});
