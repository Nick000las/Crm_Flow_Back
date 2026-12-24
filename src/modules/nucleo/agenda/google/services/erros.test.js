/* eslint-disable no-magic-numbers -- códigos HTTP literais nos casos */
import { describe, expect, it } from 'vitest';

import { MOTIVOS_DE_ERRO } from '../constants.js';
import * as erros from './erros.js';

describe('erros da integração com o Google', () => {
  it.each([
    ['erroNaoConfigurado', 503],
    ['erroReautorizar', 409],
    ['erroSemConexao', 409],
    ['erroGoogleForaDoAr', 503],
    ['erroCalendarioInvalido', 400],
    ['erroSemPermissaoNoRecurso', 403],
  ])('%s → %i, nunca 500', (fabrica, status) => {
    expect(erros[fabrica]().statusCode).toBe(status);
  });

  it('o motivo diz ao front o que fazer', () => {
    expect(erros.erroReautorizar().details.motivo).toBe(MOTIVOS_DE_ERRO.REAUTORIZAR);
    expect(erros.erroSemConexao().details.motivo).toBe(MOTIVOS_DE_ERRO.SEM_CONEXAO);
    expect(erros.erroCalendarioInvalido().fields).toHaveProperty('calendarioId');
  });
});
