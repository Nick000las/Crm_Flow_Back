/* eslint-disable no-magic-numbers -- valores literais nos casos */
/**
 * @file Testes de quando a automação pode mandar (S3-D01): horário da empresa no fuso dela, com o
 * repository simulado.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  lerFusoDoTenant,
  lerHorarioGravado,
} from '../../conhecimento/adapters/horario.repository.js';
import { proximaAberturaDoAtendimento } from './horario-do-envio.service.js';

vi.mock('../../conhecimento/adapters/horario.repository.js', () => ({
  lerFusoDoTenant: vi.fn(),
  lerHorarioGravado: vi.fn(),
}));

/** Quinta-feira, 09:00 em São Paulo (12:00Z). */
const QUINTA_9H = new Date('2030-01-10T12:00:00Z');
const gravado = (intervalos, feriados = []) => ({ intervalos, feriados });

beforeEach(() => {
  vi.resetAllMocks();
  lerFusoDoTenant.mockResolvedValue('America/Sao_Paulo');
});

describe('proximaAberturaDoAtendimento', () => {
  it('sem horário cadastrado: a qualquer hora', async () => {
    lerHorarioGravado.mockResolvedValue(gravado([]));

    await expect(proximaAberturaDoAtendimento('t-1', QUINTA_9H)).resolves.toBeNull();
  });

  it('dentro do horário: null', async () => {
    lerHorarioGravado.mockResolvedValue(gravado([{ dia: 4, inicio: '08:00', fim: '18:00' }]));

    await expect(proximaAberturaDoAtendimento('t-1', QUINTA_9H)).resolves.toBeNull();
  });

  it('fechado: o instante da próxima abertura no fuso da empresa', async () => {
    lerHorarioGravado.mockResolvedValue(gravado([{ dia: 4, inicio: '10:00', fim: '18:00' }]));

    await expect(proximaAberturaDoAtendimento('t-1', QUINTA_9H)).resolves.toEqual(
      new Date('2030-01-10T13:00:00Z'),
    );
  });

  it('sem fuso gravado usa o padrão; horário que nunca abre tenta em um dia', async () => {
    lerFusoDoTenant.mockResolvedValue(null);
    // Intervalo de início igual ao fim é ignorado: não abre nunca.
    lerHorarioGravado.mockResolvedValue(gravado([{ dia: 4, inicio: '10:00', fim: '10:00' }]));

    await expect(proximaAberturaDoAtendimento('t-1', QUINTA_9H)).resolves.toEqual(
      new Date('2030-01-11T12:00:00Z'),
    );
  });
});
