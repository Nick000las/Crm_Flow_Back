/**
 * @file Schema Zod do corpo de gravação da espera para juntar as mensagens picadas (S1-C02):
 * segundos inteiros, dentro dos limites.
 */
import { z } from 'zod';

import { ESPERA_PARA_AGRUPAR } from '../constants.js';

const { MINIMO_SEGUNDOS, MAXIMO_SEGUNDOS } = ESPERA_PARA_AGRUPAR;

export const esperaBodySchema = z
  .object({
    segundos: z
      .number({
        required_error: 'Informe segundos.',
        invalid_type_error: 'segundos deve ser um número.',
      })
      .int('Informe segundos inteiros.')
      .min(MINIMO_SEGUNDOS, `A espera vai de ${MINIMO_SEGUNDOS} a ${MAXIMO_SEGUNDOS} segundos.`)
      .max(MAXIMO_SEGUNDOS, `A espera vai de ${MINIMO_SEGUNDOS} a ${MAXIMO_SEGUNDOS} segundos.`),
  })
  .strict();
