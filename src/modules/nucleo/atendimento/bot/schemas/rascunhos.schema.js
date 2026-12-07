/**
 * @file Valida a entrada das rotas do rascunho do modo sombra (S1-D01): ids da conversa e do
 * rascunho e o texto editado.
 */
import { z } from 'zod';

import { TEXTO_DO_RASCUNHO_MAXIMO } from '../rascunhos.constants.js';

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

/** `:conversaId`. */
export const conversaDoRascunhoParamSchema = z
  .object({ conversaId: uuid('Id de conversa inválido') })
  .strict();

/** `:conversaId/rascunhos/:rascunhoId`. */
export const rascunhoParamSchema = z
  .object({
    conversaId: uuid('Id de conversa inválido'),
    rascunhoId: uuid('Id de rascunho inválido'),
  })
  .strict();

/** Aprovar e assumir: sem corpo (ou `{}`). */
export const semCorpoSchema = z.object({}).strict().default({});

/** Editar: o texto que sai no lugar do redigido. */
export const editarRascunhoBodySchema = z
  .object({
    texto: z
      .string({
        required_error: 'Informe o texto.',
        invalid_type_error: 'O texto deve ser um texto.',
      })
      .trim()
      .min(1, 'Informe o texto.')
      .max(TEXTO_DO_RASCUNHO_MAXIMO, `O texto aceita até ${TEXTO_DO_RASCUNHO_MAXIMO} caracteres.`),
  })
  .strict();
