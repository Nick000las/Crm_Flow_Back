/**
 * @file Schema Zod do corpo de gravação dos campos que o bot coleta (CFG-05). Se o campo está
 * liberado ao Assistente é regra do service; aqui só o formato.
 */
import { z } from 'zod';

import { LIMITES_DOS_CAMPOS } from '../constants.js';

const campo = z
  .object({
    chave: z.string({ required_error: 'Informe a chave do campo.' }).min(1, 'Informe a chave.'),
    obrigatorio: z.boolean({ required_error: 'Informe se o campo é obrigatório.' }),
  })
  .strict();

export const camposBodySchema = z
  .object({
    campos: z
      .array(campo, { required_error: 'Informe os campos.' })
      .max(LIMITES_DOS_CAMPOS.MAXIMO, `Escolha até ${LIMITES_DOS_CAMPOS.MAXIMO} campos.`)
      .refine(
        (campos) => new Set(campos.map(({ chave }) => chave)).size === campos.length,
        'Há campo repetido.',
      ),
  })
  .strict();
