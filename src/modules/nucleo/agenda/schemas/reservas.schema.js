/**
 * @file Valida a entrada das rotas de reserva feitas pela equipe (S2-B08): listar por pessoa,
 * agendar, cancelar e remarcar. O início vem em ISO 8601 com fuso (a tela monta pelo horário
 * livre que a agenda devolveu).
 */
import { z } from 'zod';

import { LIMITES_DA_RESERVA } from '../constants.js';
import { instanteSchema, uuid } from './comum.schema.js';

/** Quantas reservas por bloco (próximas e histórico) a ficha e o painel pedem. */
const PADRAO_DA_LISTA = 20;
const MAXIMO_DA_LISTA = 50;

export const LIMITES_DA_LISTA_POR_PESSOA = Object.freeze({
  PADRAO: PADRAO_DA_LISTA,
  MAXIMO: MAXIMO_DA_LISTA,
});

export const pessoaIdParamSchema = z.object({ pessoaId: uuid('Id de pessoa inválido') });
export const oportunidadeIdParamSchema = z.object({
  oportunidadeId: uuid('Id de oportunidade inválido'),
});
export const reservaIdParamSchema = z.object({ id: uuid('Id de reserva inválido') });

export const reservasDaPessoaQuerySchema = z.object({
  limite: z.coerce
    .number({ invalid_type_error: 'Informe o limite como número' })
    .int('Informe um limite inteiro')
    .min(1, 'O mínimo é 1')
    .max(LIMITES_DA_LISTA_POR_PESSOA.MAXIMO, `O máximo é ${LIMITES_DA_LISTA_POR_PESSOA.MAXIMO}`)
    .default(LIMITES_DA_LISTA_POR_PESSOA.PADRAO),
});

export const agendarBodySchema = z
  .object({
    pessoaId: uuid('Informe a pessoa'),
    recursoId: uuid('Informe o recurso'),
    servicoId: uuid('Informe o serviço'),
    oportunidadeId: uuid('Id de oportunidade inválido').optional(),
    inicio: instanteSchema('Informe o início em ISO 8601 com fuso'),
    chaveDeIdempotencia: z
      .string()
      .trim()
      .min(1, 'Informe a chave')
      .max(LIMITES_DA_RESERVA.CHAVE_MAXIMA, 'Chave longa demais')
      .optional(),
  })
  .strict();

export const remarcarBodySchema = z
  .object({ inicio: instanteSchema('Informe o início em ISO 8601 com fuso') })
  .strict();

/** Quem pediu o cancelamento: o cliente ou a própria equipe (padrão). `expirada` é do sistema. */
export const cancelarBodySchema = z
  .object({
    motivo: z
      .enum(['cliente', 'equipe'], { errorMap: () => ({ message: 'Use cliente ou equipe' }) })
      .optional(),
  })
  .strict();
