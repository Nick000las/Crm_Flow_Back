/**
 * @file Valida a entrada das rotas do bot na conversa (S1-D07): id da conversa, corpo vazio do
 * devolver e o prazo da pausa em minutos.
 */
import { z } from 'zod';

import { PAUSA_DO_BOT } from '../bot-na-conversa.constants.js';

const { MINUTOS_MINIMO, MINUTOS_MAXIMO } = PAUSA_DO_BOT;

/** `:conversaId`. */
export const conversaDoBotParamSchema = z
  .object({
    conversaId: z
      .string({ required_error: 'Id de conversa inválido' })
      .uuid('Id de conversa inválido'),
  })
  .strict();

/** Devolver: sem corpo (ou `{}`). */
export const devolverBodySchema = z.object({}).strict().default({});

/** Pausar: o prazo em minutos. */
export const pausarBodySchema = z
  .object({
    minutos: z
      .number({
        required_error: 'Informe por quantos minutos pausar.',
        invalid_type_error: 'Os minutos devem ser um número.',
      })
      .int('Os minutos devem ser um número inteiro.')
      .min(MINUTOS_MINIMO, `A pausa tem de ser de ${MINUTOS_MINIMO} minutos ou mais.`)
      .max(MINUTOS_MAXIMO, 'A pausa aceita até 7 dias.'),
  })
  .strict();
