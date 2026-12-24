/**
 * @file Schemas Zod das rotas de template do inbox (S1-F04): ids e os valores digitados.
 */
import { z } from 'zod';

import { LIST_LIMITS } from '#shared/constants/index.js';

import { VALOR_NO_PEDIDO_MAX } from '../constants.js';

export const templateDaConversaParamSchema = z
  .object({
    conversaId: z.string().uuid('Conversa inválida'),
    templateId: z.string().uuid('Template inválido'),
  })
  .strict();

/** Posição da variável (ou índice do botão) → texto. */
const valores = (maximo, mensagem) =>
  z
    .record(
      z.string().regex(/^\d{1,4}$/, 'Posição inválida'),
      z.string().max(VALOR_NO_PEDIDO_MAX, `Use até ${VALOR_NO_PEDIDO_MAX} caracteres`),
    )
    .refine((mapa) => Object.keys(mapa).length <= maximo, mensagem)
    .optional();

/** Só os valores: nome, idioma, categoria e texto saem do template gravado. */
export const envioDeTemplateBodySchema = z
  .object({
    valoresManuais: valores(LIST_LIMITS.GRANDE, 'Há variáveis demais preenchidas'),
    valoresDosBotoes: valores(LIST_LIMITS.MEDIA, 'Há botões demais preenchidos'),
  })
  .strict();
