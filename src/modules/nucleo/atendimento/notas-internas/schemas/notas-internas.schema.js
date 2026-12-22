/** @file Valida a entrada das rotas das notas internas (S2-G03): o texto e quem é mencionado. */
import { z } from 'zod';

import { LIMITES_DAS_NOTAS } from '../constants.js';

/** `:conversaId` e `:notaId` das rotas de uma nota. */
export const notaParamSchema = z.object({
  conversaId: z.string().uuid('Conversa inválida'),
  notaId: z.string().uuid('Nota inválida'),
});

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

/** Corpo do PATCH: a nota inteira e o `editadaEm` que o autor leu (`null` se nunca editada). */
export const editarNotaBodySchema = criarNotaBodySchema.extend({
  editadaEm: z.string().datetime('Data da edição inválida').nullable(),
});
