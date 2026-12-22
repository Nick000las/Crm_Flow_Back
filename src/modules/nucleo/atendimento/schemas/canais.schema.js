/**
 * @file Schemas Zod para validação do cadastro de canais de atendimento.
 */
import { z } from 'zod';

import { ESTADOS_GRAVAVEIS_DO_CANAL, LIMITES_DO_CANAL } from '../constants.js';

// Corpo e parâmetros do cadastro de canais (`/atendimento/canais`). `.strict()`
// recusa campo desconhecido, como no CRM; `estado: 'erro'` não passa (só o
// sistema grava).

const SO_DIGITOS = /^\d+$/;
const MENSAGEM_TEXTO = 'Informe um texto';

/** @param {string} mensagem */
const texto = (mensagem = MENSAGEM_TEXTO) =>
  z.string({ required_error: mensagem, invalid_type_error: MENSAGEM_TEXTO });

const nome = texto('Informe o nome do canal')
  .trim()
  .min(1, 'Informe o nome do canal')
  .max(LIMITES_DO_CANAL.NOME_MAX, `Use até ${LIMITES_DO_CANAL.NOME_MAX} caracteres`);

const phoneNumberId = texto('Informe o identificador do número')
  .trim()
  .regex(SO_DIGITOS, 'Use só dígitos')
  .min(
    LIMITES_DO_CANAL.PHONE_NUMBER_ID_MIN,
    `Use ao menos ${LIMITES_DO_CANAL.PHONE_NUMBER_ID_MIN} dígitos`,
  )
  .max(
    LIMITES_DO_CANAL.PHONE_NUMBER_ID_MAX,
    `Use até ${LIMITES_DO_CANAL.PHONE_NUMBER_ID_MAX} dígitos`,
  );

const numeroExibicao = texto()
  .trim()
  .max(
    LIMITES_DO_CANAL.NUMERO_EXIBICAO_MAX,
    `Use até ${LIMITES_DO_CANAL.NUMERO_EXIBICAO_MAX} caracteres`,
  );

const wabaId = texto()
  .trim()
  .regex(SO_DIGITOS, 'Use só dígitos')
  .max(LIMITES_DO_CANAL.WABA_ID_MAX, `Use até ${LIMITES_DO_CANAL.WABA_ID_MAX} dígitos`);

const token = texto()
  .trim()
  .min(LIMITES_DO_CANAL.TOKEN_MIN, `Use ao menos ${LIMITES_DO_CANAL.TOKEN_MIN} caracteres`)
  .max(LIMITES_DO_CANAL.TOKEN_MAX, `Use até ${LIMITES_DO_CANAL.TOKEN_MAX} caracteres`);

const estado = z.enum(/** @type {[string, ...string[]]} */ ([...ESTADOS_GRAVAVEIS_DO_CANAL]), {
  errorMap: () => ({ message: 'Use ativo ou inativo' }),
});

export const criarCanalBodySchema = z
  .object({
    nome,
    phoneNumberId,
    numeroExibicao: numeroExibicao.optional(),
    wabaId: wabaId.optional(),
    token: token.optional(),
    estado: estado.optional(),
  })
  .strict();

// PUT parcial: o que vier muda. `null` limpa número de exibição, WABA e token.
export const atualizarCanalBodySchema = z
  .object({
    nome: nome.optional(),
    phoneNumberId: phoneNumberId.optional(),
    numeroExibicao: numeroExibicao.nullable().optional(),
    wabaId: wabaId.nullable().optional(),
    token: token.nullable().optional(),
    estado: estado.optional(),
  })
  .strict()
  .refine((corpo) => Object.keys(corpo).length > 0, 'Informe ao menos um campo');

// S3-C06 (CAN-04): a fila padrão das conversas novas do número; `null` volta à fila padrão.
export const filaDoCanalBodySchema = z
  .object({ filaId: z.string().uuid('Fila inválida').nullable() })
  .strict();

export const canalIdParamSchema = z.object({ id: z.string().uuid('Canal inválido') }).strict();
