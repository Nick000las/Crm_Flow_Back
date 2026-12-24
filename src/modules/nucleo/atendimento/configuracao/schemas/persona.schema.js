/**
 * @file Schema Zod da persona (S1-G04): corpo de gravação do nome e do tom. Os limites do nome
 * são do service (400 com o campo), aqui só o formato.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import { TONS_VALIDOS } from '../constants.js';

const MENSAGEM_NOME = 'Informe nomeAssistente como texto';
const MENSAGEM_TOM = `Escolha um tom: ${TONS_VALIDOS.join(', ')}`;

// `.strict()` recusa campo desconhecido, como nas demais rotas do atendimento.
export const personaBodySchema = z
  .object({
    nomeAssistente: z
      .string({
        required_error: MENSAGEM_NOME,
        invalid_type_error: MENSAGEM_NOME,
      })
      .max(TEXT_LIMITS.NOME, 'O nome do assistente é longo demais'),
    tom: z.enum(TONS_VALIDOS, {
      errorMap: () => ({ message: MENSAGEM_TOM }),
    }),
  })
  .strict();
