/**
 * @file Valida a entrada das rotas da lista de espera (S3-B02): a lista da equipe (estado e página)
 * e o id da entrada a remover.
 */
import { z } from 'zod';

import { ESTADOS_DA_ESPERA } from '../constants/lista-de-espera.js';
import { paginacaoSchema, uuid } from './comum.schema.js';

/** `todas` lista os quatro estados; sem estado, só quem ainda aguarda. */
const TODAS = 'todas';

export const listaDeEsperaQuerySchema = z
  .object({
    estado: z
      .enum([...Object.values(ESTADOS_DA_ESPERA), TODAS], {
        errorMap: () => ({ message: 'Estado inválido' }),
      })
      .default(ESTADOS_DA_ESPERA.AGUARDANDO)
      .transform((estado) => (estado === TODAS ? null : estado)),
    ...paginacaoSchema,
  })
  .strict();

export const entradaIdParamSchema = z.object({ id: uuid('Id de entrada inválido') });
