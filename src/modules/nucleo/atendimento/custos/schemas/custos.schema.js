/**
 * @file Query da rota de custos mensais (S2-H03).
 */
import { z } from 'zod';

import { LIMITES_DOS_CUSTOS, MENSAGENS_DOS_CUSTOS } from '../constants.js';

export const custosQuerySchema = z.object({
  meses: z.coerce
    .number({ invalid_type_error: MENSAGENS_DOS_CUSTOS.MESES_INVALIDOS })
    .int(MENSAGENS_DOS_CUSTOS.MESES_INVALIDOS)
    .min(1, MENSAGENS_DOS_CUSTOS.MESES_INVALIDOS)
    .max(LIMITES_DOS_CUSTOS.MESES_MAXIMO, MENSAGENS_DOS_CUSTOS.MESES_INVALIDOS)
    .default(LIMITES_DOS_CUSTOS.MESES_PADRAO),
});
