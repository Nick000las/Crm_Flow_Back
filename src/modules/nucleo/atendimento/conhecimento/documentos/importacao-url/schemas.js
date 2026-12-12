/** @file Schema do corpo da importação por URL (S2-C02). */
import { z } from 'zod';

import { LIMITES_DA_IMPORTACAO } from './constants.js';

export const importarUrlSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, 'Informe o endereço da página')
    .max(LIMITES_DA_IMPORTACAO.URL_MAXIMA),
});
