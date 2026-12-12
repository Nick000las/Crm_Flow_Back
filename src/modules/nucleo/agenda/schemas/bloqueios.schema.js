/**
 * @file Valida a entrada dos bloqueios da agenda (férias, feriados e pontuais).
 */
import { z } from 'zod';

import { LIMITES_AGENDA, TIPOS_BLOQUEIO } from '../constants.js';
import {
  algumCampo,
  instanteSchema,
  MENSAGEM_ALGUM_CAMPO,
  paginacaoSchema,
  uuid,
} from './comum.schema.js';

const tipo = z.enum(Object.values(TIPOS_BLOQUEIO), {
  errorMap: () => ({ message: 'Use ferias, feriado ou pontual' }),
});
const motivo = z
  .string({ invalid_type_error: 'Informe um motivo válido' })
  .trim()
  .max(LIMITES_AGENDA.MOTIVO_MAXIMO, `Use até ${LIMITES_AGENDA.MOTIVO_MAXIMO} caracteres`)
  .transform((texto) => texto || null)
  .nullable();
const recursoId = uuid('Id de recurso inválido').nullable();
const inicio = instanteSchema(
  'Informe o início em ISO 8601 com fuso (ex.: 2026-07-01T00:00:00-03:00)',
);
const fim = instanteSchema('Informe o fim em ISO 8601 com fuso (ex.: 2026-07-15T00:00:00-03:00)');

export const bloqueioIdParamSchema = z.object({ id: uuid('Id de bloqueio inválido') });

/** `recursoId: null` bloqueia o tenant inteiro (feriado). */
export const criarBloqueioBodySchema = z
  .object({
    recursoId: recursoId.optional().default(null),
    tipo,
    motivo: motivo.optional().default(null),
    inicio,
    fim,
  })
  .strict()
  .refine((corpo) => corpo.inicio < corpo.fim, {
    message: 'O fim deve ser depois do início',
    path: ['fim'],
  });

export const editarBloqueioBodySchema = z
  .object({
    recursoId: recursoId.optional(),
    tipo: tipo.optional(),
    motivo: motivo.optional(),
    inicio: inicio.optional(),
    fim: fim.optional(),
  })
  .strict()
  .refine(algumCampo, MENSAGEM_ALGUM_CAMPO);

export const listarBloqueiosQuerySchema = z.object({
  recursoId: uuid('Id de recurso inválido').optional(),
  tipo: tipo.optional(),
  de: instanteSchema('Informe "de" em ISO 8601 com fuso').optional(),
  ate: instanteSchema('Informe "ate" em ISO 8601 com fuso').optional(),
  ...paginacaoSchema,
});
