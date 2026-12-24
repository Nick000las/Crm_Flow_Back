/* eslint-disable no-magic-numbers -- códigos HTTP literais nos casos */
import { describe, expect, it } from 'vitest';

import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as erros from './erros.js';

describe('erros tipados da agenda', () => {
  it.each([
    ['erroRecursoNaoEncontrado', 404],
    ['erroServicoNaoEncontrado', 404],
    ['erroReservaNaoEncontrada', 404],
    ['erroNomeDeRecursoEmUso', 409],
    ['erroRecursoComReservas', 409],
    ['erroUsuarioInvalido', 400],
    ['erroFusoDoTenant', 400],
  ])('%s → %i', (fabrica, status) => {
    expect(erros[fabrica]().statusCode).toBe(status);
  });

  it('o 400 aponta o campo, com o padrão e o informado', () => {
    expect(erros.erroPeriodoInvalido().fields).toHaveProperty('fim');
    expect(erros.erroPeriodoInvalido('ate').fields).toHaveProperty('ate');
    expect(erros.erroCampoInvalido('nome', 'x').fields).toEqual({ nome: ['x'] });
  });

  it('o 409 de horário e de estado leva o motivo em details', () => {
    expect(erros.erroHorarioIndisponivel('ocupado')).toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      details: { motivo: 'ocupado' },
    });

    expect(erros.erroEstadoDaReserva('cancelada', 'x').details).toEqual({ motivo: 'cancelada' });
  });
});
