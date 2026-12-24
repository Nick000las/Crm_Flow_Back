/**
 * @file Corpo do PUT do rascunho dos gatilhos de etapa (S3-E04): a lista inteira (conferida no
 * service) e a revisão lida.
 */
import { z } from 'zod';

import { LIST_LIMITS } from '#shared/constants/index.js';

const semRevisao = 'Recarregue o rascunho antes de salvar';

const revisao = z
  .number({ required_error: semRevisao, invalid_type_error: semRevisao })
  .int()
  .min(0, semRevisao);

export const salvarRascunhoDosGatilhosSchema = z
  .object({
    etapas: z
      .array(z.unknown(), {
        required_error: 'Envie a lista de etapas',
        invalid_type_error: 'Envie a lista de etapas',
      })
      .max(LIST_LIMITS.GRANDE, 'A lista tem etapas demais'),
    revisao,
    // A versão em vigor que a tela leu: ao criar, impede partir de outra sem ver.
    versaoLida: z.number().int().min(0).optional(),
  })
  .strict();

export const publicarGatilhosSchema = z
  .object({ revisao, confirmarAvisos: z.boolean().default(false) })
  .strict();
