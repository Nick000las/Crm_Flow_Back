/**
 * @file Valida a estrutura de entrada do catálogo de produtos e serviços, na área de CRM, antes
 * da execução dos casos de uso.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import { LIMITES_CATALOGO } from '../constants.js';

const PRECO_MINIMO = 0;

const nome = z
  .string({
    required_error: 'Informe o nome do item',
    invalid_type_error: 'Informe um nome válido',
  })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o nome do item')
  .max(LIMITES_CATALOGO.NOME_MAXIMO, `Use até ${LIMITES_CATALOGO.NOME_MAXIMO} caracteres`);

// Texto vazio vira "sem descrição".
const descricao = z
  .string({ invalid_type_error: 'Informe uma descrição válida' })
  .trim()
  .max(LIMITES_CATALOGO.DESCRICAO_MAXIMA, `Use até ${LIMITES_CATALOGO.DESCRICAO_MAXIMA} caracteres`)
  .transform((texto) => texto || null)
  .nullable();

// `null` = sob consulta. "A partir de" só vale com valor.
const preco = z
  .object(
    {
      centavos: z
        .number({
          required_error: 'Informe o preço em centavos',
          invalid_type_error: 'Informe o preço em centavos',
        })
        .int('Informe o preço em centavos, em número inteiro')
        .min(PRECO_MINIMO, 'O preço não pode ser negativo')
        .max(LIMITES_CATALOGO.PRECO_MAXIMO_CENTAVOS, 'Preço acima do limite'),
      aPartirDe: z
        .boolean({ invalid_type_error: 'Informe se o preço é "a partir de"' })
        .default(false),
    },
    { invalid_type_error: 'Informe o preço ou deixe vazio (sob consulta)' },
  )
  .strict()
  .nullable();

export const itemIdParamSchema = z.object({
  id: z.string({ required_error: 'Informe o id do item' }).uuid('Id de item inválido'),
});

export const criarItemBodySchema = z
  .object({
    nome,
    descricao: descricao.optional().default(null),
    preco: preco.optional().default(null),
    ativo: z.boolean({ invalid_type_error: 'Informe se o item está ativo' }).default(true),
  })
  .strict();

// PATCH: só o que veio muda. Corpo vazio é erro.
export const editarItemBodySchema = z
  .object({
    nome: nome.optional(),
    descricao: descricao.optional(),
    preco: preco.optional(),
    ativo: z.boolean({ invalid_type_error: 'Informe se o item está ativo' }).optional(),
  })
  .strict()
  .refine((corpo) => Object.keys(corpo).length > PRECO_MINIMO, {
    message: 'Informe ao menos um campo para alterar',
  });

export const listarItensQuerySchema = z.object({
  busca: z
    .string()
    .trim()
    .max(LIMITES_CATALOGO.BUSCA_MAXIMA, 'Busca muito longa')
    .optional()
    .transform((texto) => texto || undefined),
  // Sem o filtro, vêm ativos e inativos (a tela de gestão mostra os dois).
  ativo: z
    .enum(['true', 'false'], { errorMap: () => ({ message: 'Use ativo=true ou ativo=false' }) })
    .optional()
    .transform((valor) => (valor === undefined ? undefined : valor === 'true')),
  limite: z.coerce
    .number({ invalid_type_error: 'Informe um limite válido' })
    .int('Informe um limite inteiro')
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'O limite mínimo é 1')
    .max(LIMITES_CATALOGO.LIMITE_MAXIMO, `O limite máximo é ${LIMITES_CATALOGO.LIMITE_MAXIMO}`)
    .default(LIMITES_CATALOGO.LIMITE_PADRAO),
});
