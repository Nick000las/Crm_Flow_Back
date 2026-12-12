/** @file Valida a entrada das rotas das perguntas sem resposta (S2-C06). */
import { z } from 'zod';

import { uuidSchema } from '#shared/validators/index.js';

import { SITUACOES_DA_LACUNA } from '../constants.js';

export const lacunaParamSchema = z.object({ id: uuidSchema });

export const listaDeLacunasSchema = z.object({
  situacao: z
    .enum([SITUACOES_DA_LACUNA.ABERTA, SITUACOES_DA_LACUNA.IGNORADA, SITUACOES_DA_LACUNA.RESOLVIDA])
    .default(SITUACOES_DA_LACUNA.ABERTA),
});
