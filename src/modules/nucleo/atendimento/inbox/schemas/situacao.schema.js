/**
 * @file Valida o corpo de `PATCH /atendimento/conversas/:conversaId/situacao` (S2-G05, INB-15).
 * `atalho` ou `ate` só valem para `adiar`; o service confere a data e o fuso do tenant.
 */
import { z } from 'zod';

import { ACOES_DA_SITUACAO, ATALHOS_DE_ADIAMENTO } from '../situacao.constants.js';

export const alterarSituacaoBodySchema = z
  .object({
    acao: z.enum(/** @type {[string, ...string[]]} */ (Object.values(ACOES_DA_SITUACAO)), {
      errorMap: () => ({ message: 'Ação inválida' }),
    }),
    atalho: z
      .enum(/** @type {[string, ...string[]]} */ (Object.values(ATALHOS_DE_ADIAMENTO)), {
        errorMap: () => ({ message: 'Atalho inválido' }),
      })
      .optional(),
    ate: z
      .string({ invalid_type_error: 'Informe a data como texto' })
      .datetime({ offset: true, message: 'Informe a data com fuso, em ISO 8601' })
      .optional(),
  })
  .strict();
