/**
 * @file Valida a entrada das rotas de atribuição e transferência da conversa (S1-E03).
 */
import { z } from 'zod';

import { NOTA_DA_TRANSFERENCIA_MAXIMO } from '../atribuicao.constants.js';

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

/** Atribuir: sem corpo (ou sem `paraUsuarioId`) é "pegar para si"; o DONO atribui a alguém. */
export const atribuirBodySchema = z
  .object({ paraUsuarioId: uuid('Id de usuário inválido').optional() })
  .strict()
  .default({});

/** Transferir: o destino e a nota opcional (vazia vira ausente). */
export const transferirBodySchema = z
  .object({
    paraUsuarioId: uuid('Id de usuário inválido'),
    nota: z
      .string()
      .trim()
      .max(
        NOTA_DA_TRANSFERENCIA_MAXIMO,
        `A nota aceita até ${NOTA_DA_TRANSFERENCIA_MAXIMO} caracteres`,
      )
      .optional()
      .transform((nota) => (nota ? nota : undefined)),
  })
  .strict();
