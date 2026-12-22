/**
 * @file Schemas Zod das rotas de e-mail do lead (M6.4).
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import { LIMITES_EMAIL, PAGINACAO_EMAILS } from '../constants.js';
import { enderecoAceito } from '../services/emails-regras.js';

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

export const emailIdParamSchema = z.object({ id: uuid('E-mail inválido') });

export const anexoIdParamSchema = z.object({ anexoId: uuid('Anexo inválido') });

export const vincularEmailBodySchema = z.object({ leadId: uuid('Escolha um lead') });

export const listarEmailsQuerySchema = z.object({
  pagina: z.coerce.number().int().positive().default(1),
  tamanho: z.coerce
    .number()
    .int()
    .positive()
    .max(PAGINACAO_EMAILS.TAMANHO_MAXIMO)
    .default(PAGINACAO_EMAILS.TAMANHO_PADRAO),
});

export const salvarEnderecoBodySchema = z.object({
  endereco: z
    .string({ required_error: 'Informe o endereço', invalid_type_error: 'Endereço inválido' })
    .trim()
    .toLowerCase()
    .refine(enderecoAceito, {
      message: `Use de ${LIMITES_EMAIL.ENDERECO_MIN} a ${LIMITES_EMAIL.ENDERECO_MAX} letras sem acento, números ou hífen; alguns nomes são reservados`,
    }),
});

/** Texto que o Postgres aceita: sem o byte NUL. */
const semNul = (valor) => !valor.includes('\u0000');

export const enviarEmailBodySchema = z.object({
  /** Uma por clique: repetir a mesma não envia de novo. */
  chave: uuid('Chave de envio inválida'),
  assunto: z
    .string({ required_error: 'Informe o assunto', invalid_type_error: 'Assunto inválido' })
    .trim()
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o assunto')
    .max(
      LIMITES_EMAIL.ASSUNTO_ESCRITO,
      `O assunto pode ter no máximo ${LIMITES_EMAIL.ASSUNTO_ESCRITO} caracteres`,
    )
    .refine((valor) => semNul(valor) && !/[\r\n]/.test(valor), 'Assunto inválido'),
  texto: z
    .string({ required_error: 'Escreva o e-mail', invalid_type_error: 'Texto inválido' })
    .trim()
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Escreva o e-mail')
    .max(
      LIMITES_EMAIL.TEXTO_ESCRITO,
      `O texto pode ter no máximo ${LIMITES_EMAIL.TEXTO_ESCRITO} caracteres`,
    )
    .refine(semNul, 'Texto inválido'),
  emRespostaA: uuid('E-mail respondido inválido').optional(),
});
