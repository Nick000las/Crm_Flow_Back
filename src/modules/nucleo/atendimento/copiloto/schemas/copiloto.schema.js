/**
 * @file Valida a entrada das rotas do copiloto do atendente (S2-G01, S2-G02).
 */
import { z } from 'zod';

import { LIMITES_DO_COPILOTO } from '../constants.js';

/** `:conversaId`. */
export const conversaDoCopilotoParamSchema = z
  .object({
    conversaId: z
      .string({ required_error: 'Id de conversa inválido' })
      .uuid('Id de conversa inválido'),
  })
  .strict();

/** Sugerir e resumir: sem corpo (ou `{}`). */
export const semCorpoSchema = z.object({}).strict().default({});

/** Melhorar: o texto que o atendente escreveu no campo. */
export const melhorarTextoBodySchema = z
  .object({
    texto: z
      .string({ required_error: 'Informe o texto', invalid_type_error: 'Texto inválido' })
      .trim()
      .min(1, 'Informe o texto')
      .max(LIMITES_DO_COPILOTO.TEXTO_MAX, 'Texto grande demais'),
  })
  .strict();
