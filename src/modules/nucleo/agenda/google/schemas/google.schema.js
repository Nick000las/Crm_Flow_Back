/**
 * @file Valida a entrada das rotas da integração com o Google Calendar (S2-B04): o recurso do
 * vínculo, o calendário escolhido e o retorno do OAuth no callback público.
 */
import { z } from 'zod';

import { uuid } from '#modules/nucleo/agenda/schemas/comum.schema.js';

import { LIMITES_DO_GOOGLE } from '../constants.js';

/** Tamanho máximo aceito nos parâmetros do callback (o Google manda bem menos). */
const PARAMETRO_MAXIMO = 4096;

export const recursoDoVinculoParamSchema = z.object({
  recursoId: uuid('Id de recurso inválido'),
});

export const vincularBodySchema = z
  .object({
    calendarioId: z
      .string({ required_error: 'Escolha um calendário' })
      .trim()
      .min(1, 'Escolha um calendário')
      .max(LIMITES_DO_GOOGLE.CALENDARIO_ID_MAXIMO, 'Calendário inválido'),
  })
  .strict();

/** O que o Google devolve no redirecionamento (`code` + `state`, ou `error` + `state`). */
export const callbackQuerySchema = z
  .object({
    code: z.string().max(PARAMETRO_MAXIMO).optional(),
    state: z.string().max(PARAMETRO_MAXIMO).optional(),
    error: z.string().max(PARAMETRO_MAXIMO).optional(),
  })
  .passthrough();
