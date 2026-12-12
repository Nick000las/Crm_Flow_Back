/**
 * @file Valida a entrada do expediente semanal de um recurso ("HH:MM" local, de 0 a 24:00).
 */
import { z } from 'zod';

import { LIMITES_AGENDA, TEMPO } from '../constants.js';
import { horaDoDiaSchema } from './comum.schema.js';

const intervalo = z
  .object({
    diaSemana: z
      .number({ required_error: 'Informe o dia da semana (0 a 6)' })
      .int('Informe o dia da semana (0 a 6)')
      .min(0, 'Informe o dia da semana (0 = domingo a 6 = sábado)')
      .max(TEMPO.DIAS_POR_SEMANA - 1, 'Informe o dia da semana (0 = domingo a 6 = sábado)'),
    inicio: horaDoDiaSchema('Informe o início como HH:MM'),
    fim: horaDoDiaSchema('Informe o fim como HH:MM (24:00 = fim do dia)'),
  })
  .strict()
  .refine((item) => item.inicio < item.fim, {
    message: 'O fim deve ser depois do início',
    path: ['fim'],
  })
  .refine((item) => item.inicio < TEMPO.MINUTOS_POR_DIA, {
    message: 'O início deve ser antes de 24:00',
    path: ['inicio'],
  });

/** Troca o expediente inteiro do recurso. Lista vazia = sem expediente (nenhum horário livre). */
export const definirExpedienteBodySchema = z
  .object({
    intervalos: z
      .array(intervalo, { required_error: 'Informe os intervalos do expediente' })
      .max(LIMITES_AGENDA.EXPEDIENTE_INTERVALOS_MAXIMO, 'Intervalos demais no expediente'),
  })
  .strict();
