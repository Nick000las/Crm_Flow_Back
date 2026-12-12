/**
 * @file Schemas das rotas da biblioteca de arquivos enviáveis (S2-D01).
 */
import { z } from 'zod';

import { uuidSchema } from '#shared/validators/index.js';

import {
  ESTADOS_DO_ARQUIVO_ENVIAVEL,
  FOLGA_DO_SCHEMA,
  LIMITES_DOS_ARQUIVOS_ENVIAVEIS as LIMITES,
} from '../constants.js';

const ESTADOS = /** @type {[string, ...string[]]} */ ([
  ...Object.values(ESTADOS_DO_ARQUIVO_ENVIAVEL),
]);

export const arquivoEnviavelParamSchema = z.object({ id: uuidSchema }).strict();

export const listaQuerySchema = z.object({ estado: z.enum(ESTADOS).optional() }).strict();

export const auditoriaQuerySchema = z.object({ arquivoId: uuidSchema.optional() }).strict();

/** PATCH: nome, "quando enviar", etiquetas e/ou estado (arquivar e reativar). */
export const edicaoBodySchema = z
  .object({
    nome: z
      .string()
      .max(LIMITES.NOME_MAXIMO * FOLGA_DO_SCHEMA)
      .optional(),
    quandoEnviar: z
      .string()
      .max(LIMITES.QUANDO_MAXIMO * FOLGA_DO_SCHEMA)
      .optional(),
    tags: z
      .array(z.string().max(LIMITES.TAG_MAXIMA * FOLGA_DO_SCHEMA))
      .max(LIMITES.TAGS_MAXIMAS * FOLGA_DO_SCHEMA)
      .optional(),
    estado: z.enum(ESTADOS).optional(),
  })
  .strict()
  .refine((corpo) => Object.keys(corpo).length > 0, { message: 'Informe o que mudar' });

export const envioManualBodySchema = z.object({ conversaId: uuidSchema }).strict();
