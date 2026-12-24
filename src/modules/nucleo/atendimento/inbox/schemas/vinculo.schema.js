/**
 * @file Valida a entrada das rotas de vínculo manual da conversa (S1-E06): o id da conversa, a
 * busca (texto ou ids separados por vírgula) e o id da pessoa escolhida.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

/** `:conversaId` das rotas do inbox. */
export const conversaParamSchema = z
  .object({ conversaId: uuid('Id de conversa inválido') })
  .strict();

/**
 * Query da busca para vínculo: `busca` (texto) ou `ids` (lista separada por vírgula, os candidatos
 * da duplicidade). Quem confere a escolha é a API do CRM; aqui só a forma da query.
 */
export const buscarPessoasQuerySchema = z
  .object({
    busca: z.string().max(TEXT_LIMITS.TEXTO_CURTO, 'A busca é longa demais').optional(),
    ids: z
      .string()
      .max(TEXT_LIMITS.TEXTO_EXTENSO, 'Há ids demais na busca')
      .optional()
      .transform((texto) =>
        texto
          ?.split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    limite: z.coerce.number().int().optional(),
  })
  .strict();

/** Corpo do vínculo: a pessoa escolhida. */
export const vincularPessoaBodySchema = z
  .object({ pessoaId: uuid('Id de pessoa inválido') })
  .strict();
