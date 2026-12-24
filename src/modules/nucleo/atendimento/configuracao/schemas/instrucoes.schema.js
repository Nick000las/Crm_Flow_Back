/**
 * @file Schema Zod do corpo de gravação das instruções (CFG-04). Limite e HTML são do service
 * (`limites.validacao.js`, 400 com o campo); aqui só o formato.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

export const instrucoesBodySchema = z
  .object({
    instrucoes: z
      .string({
        required_error: 'Informe instrucoes.',
        invalid_type_error: 'instrucoes deve ser um texto.',
      })
      .max(TEXT_LIMITS.TEXTO_EXTENSO, 'As instruções são longas demais.'),
  })
  .strict();
