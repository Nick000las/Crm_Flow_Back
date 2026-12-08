/**
 * @file Schema Zod da configuração do prazo de aprovação (S1-D02).
 */
import { z } from 'zod';

import { ACOES_DO_PRAZO, LIMITES_DO_PRAZO } from '../constants.js';

const { MINUTOS_MINIMO, MINUTOS_MAXIMO } = LIMITES_DO_PRAZO;
const FORA_DO_LIMITE = `O prazo vai de ${MINUTOS_MINIMO} a ${MINUTOS_MAXIMO} minutos.`;

export const configDoPrazoBodySchema = z
  .object({
    prazoMinutos: z
      .number({
        required_error: 'Informe o prazo (ou null para não ter prazo).',
        invalid_type_error: 'O prazo é um número de minutos.',
      })
      .int('O prazo é um número inteiro de minutos.')
      .min(MINUTOS_MINIMO, FORA_DO_LIMITE)
      .max(MINUTOS_MAXIMO, FORA_DO_LIMITE)
      .nullable(),
    acao: z.enum([ACOES_DO_PRAZO.SEGURAR, ACOES_DO_PRAZO.ENVIAR, ACOES_DO_PRAZO.AVISAR], {
      errorMap: () => ({ message: 'Escolha segurar, enviar ou avisar.' }),
    }),
  })
  .strict()
  .refine(({ acao, prazoMinutos }) => acao === ACOES_DO_PRAZO.SEGURAR || prazoMinutos !== null, {
    message: 'Enviar ou avisar exige um prazo.',
    path: ['prazoMinutos'],
  });
