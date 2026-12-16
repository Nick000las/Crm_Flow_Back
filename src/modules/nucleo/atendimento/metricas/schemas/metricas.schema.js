/**
 * @file Schema Zod da consulta dos números do atendimento (S2-H01 e S2-H02): período em dias
 * `AAAA-MM-DD` (no fuso da empresa) e canal opcional.
 */
import { z } from 'zod';

import { diasDoPeriodo, diaValido } from '../calculo.js';
import { FORMATO_DO_DIA, LIMITES_DAS_METRICAS } from '../constants.js';

const MENSAGEM_DIA = 'Data inválida: use o formato AAAA-MM-DD.';

const dia = z.string().regex(FORMATO_DO_DIA, MENSAGEM_DIA).refine(diaValido, MENSAGEM_DIA);

export const metricasQuerySchema = z
  .object({
    de: dia.optional(),
    ate: dia.optional(),
    canalId: z.string().uuid('Canal inválido.').optional(),
  })
  .strict()
  .superRefine(({ de, ate }, ctx) => {
    if (Boolean(de) !== Boolean(ate)) {
      ctx.addIssue({
        code: 'custom',
        path: [de ? 'ate' : 'de'],
        message: 'Informe as duas datas do período, ou nenhuma.',
      });

      return;
    }

    if (!de || !ate) {
      return;
    }

    if (de > ate) {
      ctx.addIssue({
        code: 'custom',
        path: ['ate'],
        message: 'A data final não pode ser antes da inicial.',
      });
    } else if (diasDoPeriodo(de, ate) > LIMITES_DAS_METRICAS.DIAS_MAXIMOS) {
      ctx.addIssue({
        code: 'custom',
        path: ['ate'],
        message: `O período pode ter no máximo ${LIMITES_DAS_METRICAS.DIAS_MAXIMOS} dias.`,
      });
    }
  });
