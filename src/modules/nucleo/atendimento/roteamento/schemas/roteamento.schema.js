/** @file Valida a entrada das rotas de equipes, presença e roteamento do atendimento (S3-C01 a S3-C03). */
import { z } from 'zod';

import { LIMITES_DO_ROTEAMENTO, MENSAGENS_DO_ROTEAMENTO as M } from '../constants.js';

const limite = z
  .number({ invalid_type_error: M.LIMITE_INVALIDO })
  .int(M.LIMITE_INVALIDO)
  .min(LIMITES_DO_ROTEAMENTO.LIMITE_MINIMO, M.LIMITE_INVALIDO)
  .max(LIMITES_DO_ROTEAMENTO.LIMITE_MAXIMO, M.LIMITE_INVALIDO)
  .nullable();

const nome = z
  .string({ required_error: M.NOME_OBRIGATORIO, invalid_type_error: M.NOME_OBRIGATORIO })
  .trim()
  .min(1, M.NOME_OBRIGATORIO)
  .max(LIMITES_DO_ROTEAMENTO.NOME_DA_FILA, M.NOME_LONGO);

const membros = z
  .array(z.string().uuid('Id de usuário inválido'), {
    invalid_type_error: 'Informe a lista de pessoas',
  })
  .max(LIMITES_DO_ROTEAMENTO.MEMBROS_POR_FILA, M.MEMBROS_DEMAIS);

/** `PUT /atendimento/roteamento`: a chave e o limite padrão (`null` = sem limite). */
export const roteamentoBodySchema = z
  .object({
    ativo: z.boolean({
      required_error: 'Informe se o roteamento fica ligado',
      invalid_type_error: 'Informe verdadeiro ou falso',
    }),
    limitePadrao: limite.default(null),
  })
  .strict();

/** `POST /atendimento/filas`. */
export const novaFilaBodySchema = z.object({ nome, membros: membros.default([]) }).strict();

/** `PATCH /atendimento/filas/:filaId`: ao menos um campo. */
export const mudancaDaFilaBodySchema = z
  .object({ nome: nome.optional(), membros: membros.optional() })
  .strict()
  .refine((corpo) => corpo.nome !== undefined || corpo.membros !== undefined, {
    message: 'Informe o nome ou as pessoas da fila',
  });

/** `:filaId`. */
export const filaParamSchema = z.object({ filaId: z.string().uuid('Fila inválida') }).strict();

/** `:usuarioId`. */
export const atendenteParamSchema = z
  .object({ usuarioId: z.string().uuid('Id de usuário inválido') })
  .strict();

/** `PUT /atendimento/atendentes/:usuarioId/limite`. */
export const limiteBodySchema = z.object({ limite }).strict();

/** `PUT /atendimento/presenca`. */
export const presencaBodySchema = z
  .object({
    disponivel: z.boolean({
      required_error: 'Informe se você está disponível',
      invalid_type_error: 'Informe verdadeiro ou falso',
    }),
  })
  .strict();
