/**
 * @file Valida a consulta de horários livres de um recurso para um serviço.
 */
import { z } from 'zod';

import { LIMITES_AGENDA, PASSO_MINIMO_MINUTOS } from '../constants.js';
import { instanteSchema, uuid } from './comum.schema.js';

export const horariosQuerySchema = z.object({
  servicoId: uuid('Informe o serviço'),
  de: instanteSchema('Informe "de" em ISO 8601 com fuso'),
  ate: instanteSchema('Informe "ate" em ISO 8601 com fuso'),
  passoMinutos: z.coerce
    .number({ invalid_type_error: 'Informe o passo em minutos' })
    .int('Informe o passo em minutos inteiros')
    .min(PASSO_MINIMO_MINUTOS, `O passo mínimo é de ${PASSO_MINIMO_MINUTOS} minutos`)
    .max(LIMITES_AGENDA.DURACAO_MAXIMA_MINUTOS, 'Passo acima de 24 horas')
    .optional(),
});
