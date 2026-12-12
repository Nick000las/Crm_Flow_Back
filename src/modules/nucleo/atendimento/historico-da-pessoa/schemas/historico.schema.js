/**
 * @file Schemas da rota da linha do tempo da pessoa (E04): o id da pessoa e a query (tipo, limite e
 * cursor). Limite de 1 a 50, padrão 20.
 */
import { z } from 'zod';

import { LIMITES_DO_HISTORICO, TIPOS_ACEITOS } from '../constants.js';

const LIMITE_INVALIDO = `O limite vai de 1 a ${LIMITES_DO_HISTORICO.MAXIMO}.`;
/** Tamanho máximo do cursor que a rota aceita (o cursor real tem uns 100 caracteres). */
const TAMANHO_MAXIMO_DO_CURSOR = 500;

export const pessoaDoHistoricoParamSchema = z
  .object({ pessoaId: z.string().uuid('Id de pessoa inválido') })
  .strict();

export const historicoDaPessoaQuerySchema = z
  .object({
    tipo: z
      .enum(TIPOS_ACEITOS, { errorMap: () => ({ message: 'Tipo de evento inválido' }) })
      .optional(),
    limite: z.coerce
      .number()
      .int(LIMITE_INVALIDO)
      .min(1, LIMITE_INVALIDO)
      .max(LIMITES_DO_HISTORICO.MAXIMO, LIMITE_INVALIDO)
      .default(LIMITES_DO_HISTORICO.PADRAO),
    cursor: z.string().min(1).max(TAMANHO_MAXIMO_DO_CURSOR, 'Cursor inválido').optional(),
  })
  .strict();
