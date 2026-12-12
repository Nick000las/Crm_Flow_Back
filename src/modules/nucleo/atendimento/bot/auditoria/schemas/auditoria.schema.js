/**
 * @file Schemas Zod da consulta de auditoria do bot (S1-D09).
 */
import { z } from 'zod';

import { LIMITES_DA_AUDITORIA } from '../constants.js';

const { PAGINA_PADRAO, PAGINA_MAXIMA } = LIMITES_DA_AUDITORIA;
const LIMITE_INVALIDO = `O limite vai de 1 a ${PAGINA_MAXIMA}.`;

export const conversaDaAuditoriaParamSchema = z
  .object({ conversaId: z.string().uuid('Id de conversa inválido') })
  .strict();

export const paginaDaAuditoriaQuerySchema = z
  .object({
    limite: z.coerce
      .number()
      .int(LIMITE_INVALIDO)
      .min(1, LIMITE_INVALIDO)
      .max(PAGINA_MAXIMA, LIMITE_INVALIDO)
      .default(PAGINA_PADRAO),
    cursor: z.string().uuid('Cursor inválido').optional(),
  })
  .strict();

/** S2-C04: a mensagem do bot cuja fonte o atendente quer ver. */
export const mensagemDaFonteParamSchema = z
  .object({
    conversaId: z.string().uuid('Id de conversa inválido'),
    mensagemId: z.string().uuid('Id de mensagem inválido'),
  })
  .strict();
