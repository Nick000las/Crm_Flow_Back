/** @file Valida a entrada das rotas das perguntas sem resposta (S2-C06). */
import { z } from 'zod';

import { dataDeCalendarioValida } from '#modules/nucleo/atendimento/conhecimento/documentos/configuracao.js';
import { MENSAGENS_DOS_DOCUMENTOS } from '#modules/nucleo/atendimento/conhecimento/documentos/constants.js';
import { uuidSchema } from '#shared/validators/index.js';

import { LIMITES_DO_DOCUMENTO_DA_LACUNA as LIMITES, SITUACOES_DA_LACUNA } from '../constants.js';

export const lacunaParamSchema = z.object({ id: uuidSchema });

export const listaDeLacunasSchema = z.object({
  situacao: z
    .enum([SITUACOES_DA_LACUNA.ABERTA, SITUACOES_DA_LACUNA.IGNORADA, SITUACOES_DA_LACUNA.RESOLVIDA])
    .default(SITUACOES_DA_LACUNA.ABERTA),
});

/** S3-F08: o documento que responde à pergunta. */
export const documentoDaLacunaSchema = z
  .object({
    titulo: z
      .string()
      .trim()
      .min(1, 'Dê um título ao documento')
      .max(LIMITES.TITULO_MAXIMO, `O título tem até ${LIMITES.TITULO_MAXIMO} caracteres`),
    texto: z
      .string()
      .trim()
      .min(1, 'Escreva a resposta')
      .max(LIMITES.TEXTO_MAXIMO, `O texto tem até ${LIMITES.TEXTO_MAXIMO} caracteres`),
    validoAte: z
      .string()
      .refine(dataDeCalendarioValida, MENSAGENS_DOS_DOCUMENTOS.VALIDADE_INVALIDA)
      .nullable()
      .optional(),
  })
  .strict();
