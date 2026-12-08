/**
 * @file Schema Zod do simulador (S1-G06): a conversa de teste e os dublês opcionais da pessoa, do
 * catálogo e das tags (S1-B09), com tamanhos limitados (tudo isto vai ao modelo e custa).
 */
import { z } from 'zod';

import { DIRECOES_DA_MENSAGEM, MODOS_DA_IA } from '#modules/nucleo/atendimento/constants.js';

import { LIMITES_DO_SIMULADOR as LIMITES } from '../simulador/constants.js';

const mensagemSchema = z
  .object({
    direcao: z.enum([DIRECOES_DA_MENSAGEM.ENTRADA, DIRECOES_DA_MENSAGEM.SAIDA]),
    texto: z.string().trim().min(1, 'Escreva a mensagem').max(LIMITES.TEXTO_DA_EMPRESA),
  })
  .strict()
  .refine(
    (mensagem) =>
      mensagem.direcao !== DIRECOES_DA_MENSAGEM.ENTRADA ||
      mensagem.texto.length <= LIMITES.TEXTO_DO_CLIENTE,
    {
      path: ['texto'],
      message: `A mensagem do cliente tem no máximo ${LIMITES.TEXTO_DO_CLIENTE} caracteres`,
    },
  );

const historicoSchema = z
  .array(mensagemSchema)
  .min(1, 'Envie ao menos uma mensagem')
  .max(LIMITES.MENSAGENS, `Envie no máximo ${LIMITES.MENSAGENS} mensagens`)
  .refine((historico) => historico.at(-1)?.direcao === DIRECOES_DA_MENSAGEM.ENTRADA, {
    message: 'A última mensagem precisa ser do cliente',
  });

const valorDoCampoSchema = z.union([
  z.string().max(LIMITES.VALOR_DO_CAMPO),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

const pessoaSchema = z
  .object({
    campos: z
      .record(z.string().min(1).max(LIMITES.NOME_DO_CAMPO), valorDoCampoSchema)
      .refine((campos) => Object.keys(campos).length <= LIMITES.CAMPOS_DA_PESSOA, {
        message: `Envie no máximo ${LIMITES.CAMPOS_DA_PESSOA} campos`,
      }),
    situacao: z.string().max(LIMITES.NOME_DO_CAMPO).nullish(),
  })
  .strict();

const itemDoCatalogoSchema = z
  .object({
    nome: z.string().trim().min(1).max(LIMITES.NOME_DO_ITEM),
    descricao: z.string().max(LIMITES.DESCRICAO_DO_ITEM).nullable().default(null),
    preco: z
      .object({
        centavos: z.number().int().nonnegative().safe(),
        aPartirDe: z.boolean().default(false),
      })
      .strict()
      .nullable()
      .default(null),
  })
  .strict();

/** S1-B09: as tags que o dublê do CRM deixa o bot aplicar (no real, `listarTagsDoBot`). */
const tagSchema = z
  .object({
    chave: z.string().trim().min(1).max(LIMITES.ROTULO_DA_TAG),
    rotulo: z.string().trim().min(1).max(LIMITES.ROTULO_DA_TAG),
  })
  .strict();

// `.strict()` recusa campo desconhecido (inclusive `tenantId`, que vem só do login).
export const simuladorBodySchema = z
  .object({
    historico: historicoSchema,
    pessoa: pessoaSchema.optional(),
    catalogo: z.array(itemDoCatalogoSchema).max(LIMITES.ITENS_DO_CATALOGO).optional(),
    tags: z.array(tagSchema).max(LIMITES.TAGS, `Envie no máximo ${LIMITES.TAGS} tags`).optional(),
    modoIa: z.enum([MODOS_DA_IA.SHADOW, MODOS_DA_IA.AUTOPILOT]).optional(),
  })
  .strict();
