/**
 * @file Schemas Zod das rotas de template do inbox (S1-F04): ids e os valores digitados.
 */
import { z } from 'zod';

import { VALOR_NO_PEDIDO_MAX } from '../constants.js';

export const templateDaConversaParamSchema = z
  .object({
    conversaId: z.string().uuid('Conversa inválida'),
    templateId: z.string().uuid('Template inválido'),
  })
  .strict();

/** Posição da variável (ou índice do botão) → texto. */
const valores = z
  .record(
    z.string().regex(/^\d{1,4}$/, 'Posição inválida'),
    z.string().max(VALOR_NO_PEDIDO_MAX, `Use até ${VALOR_NO_PEDIDO_MAX} caracteres`),
  )
  .optional();

/** Só os valores: nome, idioma, categoria e texto saem do template gravado. */
export const envioDeTemplateBodySchema = z
  .object({ valoresManuais: valores, valoresDosBotoes: valores })
  .strict();
