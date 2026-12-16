/** @file Valida a entrada das rotas das notas internas (S2-G03): o texto e quem é mencionado. */
import { z } from 'zod';

import { LIMITES_DAS_NOTAS } from '../constants.js';

/** Corpo de `POST /atendimento/conversas/:conversaId/notas`. */
export const criarNotaBodySchema = z
  .object({
    texto: z
      .string({ required_error: 'Escreva a nota', invalid_type_error: 'Nota inválida' })
      .trim()
      .min(1, 'Escreva a nota')
      .max(
        LIMITES_DAS_NOTAS.TEXTO_MAXIMO,
        `A nota tem até ${LIMITES_DAS_NOTAS.TEXTO_MAXIMO} caracteres`,
      ),
    mencoes: z
      .array(z.string().uuid('Id de usuário inválido'))
      .max(
        LIMITES_DAS_NOTAS.MENCOES_MAXIMO,
        `Mencione até ${LIMITES_DAS_NOTAS.MENCOES_MAXIMO} colegas`,
      )
      .default([])
      .transform((ids) => [...new Set(ids)]),
  })
  .strict();
