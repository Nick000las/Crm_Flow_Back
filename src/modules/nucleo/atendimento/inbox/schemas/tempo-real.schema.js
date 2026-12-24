/**
 * @file Valida a identidade do socket `/atendimento`, a entrada de `avisarConversa` e o envelope
 * que viaja pelo Redis entre o processo que grava e as instâncias HTTP (C12).
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import { CODIGOS_DE_AVISO, ENTREGA_DE_AVISOS, TIPOS_DE_AVISO } from '../constants.js';

const id = z.string().uuid();

/** O que o access token do handshake precisa ter. */
export const identidadeDoSocketSchema = z.object({
  tenantId: id,
  userId: id,
  role: z.string().min(1).max(TEXT_LIMITS.CHAVE, 'Papel inválido'),
  exp: z.number().int().positive(),
});

export const tipoDeAvisoSchema = z.enum(
  /** @type {[string, ...string[]]} */ (Object.values(TIPOS_DE_AVISO)),
);

/** Parâmetros de `avisarConversa`: só ids e códigos fixos (nada de texto). */
export const entradaDoAvisoSchema = z.object({
  tenantId: id,
  conversaId: id,
  tipo: tipoDeAvisoSchema,
  extras: z
    .object({
      mensagemId: id.optional(),
      rascunhoId: id.optional(),
      codigo: z
        .enum(/** @type {[string, ...string[]]} */ (Object.values(CODIGOS_DE_AVISO)))
        .optional(),
      responsavelAnteriorId: id.nullable().optional(),
    })
    .strict(),
});

/** Payload de `atendimento:conversa` (a lista fechada do contrato). */
export const avisoSchema = z
  .object({
    id,
    tipo: tipoDeAvisoSchema,
    conversaId: id,
    mensagemId: id.optional(),
    rascunhoId: id.optional(),
    codigo: z
      .enum(/** @type {[string, ...string[]]} */ (Object.values(CODIGOS_DE_AVISO)))
      .optional(),
    em: z.string().datetime(),
  })
  .strict();

/** O que vai pelo canal Redis: o aviso e o necessário para escolher as salas. */
export const envelopeDoAvisoSchema = z
  .object({
    v: z.literal(ENTREGA_DE_AVISOS.VERSAO_DO_ENVELOPE),
    tenantId: id,
    responsavelId: id.nullable(),
    responsavelAnteriorId: id.optional(),
    aviso: avisoSchema,
  })
  .strict();
