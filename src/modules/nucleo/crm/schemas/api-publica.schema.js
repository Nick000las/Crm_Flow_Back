/**
 * @file Schemas Zod da API pública interna do CRM.
 */
import { z } from 'zod';

import { ROLES, TEXT_LIMITS } from '#shared/constants/index.js';

import {
  BUSCA_PARA_VINCULO,
  CANAIS_DO_ATENDIMENTO,
  CHAVES_FORA_DA_EDICAO_PELA_API,
  LIMITES_CATALOGO,
  MENSAGENS_API_PUBLICA,
  ORIGENS_ATOR,
} from '../constants.js';
import { criarAtividadeBodySchema } from './atividades.schema.js';
import { atualizarLeadBodySchema } from './leads.schema.js';
import { criarOportunidadeBodySchema, mudarStatusBodySchema } from './oportunidades.schema.js';

/**
 * Entradas da API pública do CRM (C3, docs/bot/contratos.md). Quem chama é
 * outro módulo, não o HTTP: o service converte o erro do Zod no mesmo 400
 * `VALIDATION_ERROR` das rotas. O tenant nunca vem daqui: vem do `ator`.
 */

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

/** `Ator` (C2): quem executa. */
export const atorSchema = z.object({
  tenantId: uuid('Ator sem tenant'),
  usuarioId: uuid('Ator sem usuário'),
  papel: z.enum(/** @type {[string, ...string[]]} */ (Object.values(ROLES))),
  origem: z.enum(/** @type {[string, ...string[]]} */ (Object.values(ORIGENS_ATOR))),
});

export const idDaPessoaSchema = uuid('Id de pessoa inválido');
export const idDaOportunidadeSchema = uuid('Id de oportunidade inválido');
export const idDoFormularioSchema = uuid('Id de formulário inválido');

const telefone = z
  .string({
    required_error: MENSAGENS_API_PUBLICA.TELEFONE_OBRIGATORIO,
    invalid_type_error: MENSAGENS_API_PUBLICA.TELEFONE_INVALIDO,
  })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, MENSAGENS_API_PUBLICA.TELEFONE_OBRIGATORIO);

const canal = z.enum(/** @type {[string, ...string[]]} */ ([...CANAIS_DO_ATENDIMENTO]), {
  errorMap: () => ({ message: `Use um destes canais: ${CANAIS_DO_ATENDIMENTO.join(', ')}` }),
});

export const identificarPessoaSchema = z.object({ telefone });

// Na Sprint 0, só telefone: `handle` é aceito e ainda não identifica ninguém.
export const identificarOuCriarPessoaSchema = z.object({
  canal,
  telefone,
  handle: z.string().optional(),
  nome: z
    .string({ invalid_type_error: 'Informe um nome válido' })
    .trim()
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe um nome válido')
    .optional(),
});

export const lerContextoSchema = z
  .object({ campos: z.array(z.string()).optional() })
  .strict()
  .default({});

/** `listarCatalogo` (S1-B13): busca livre opcional e limite (padrão e máximo 200). */
export const listarCatalogoSchema = z
  .object({
    busca: z
      .string({ invalid_type_error: 'Informe a busca como texto' })
      .trim()
      .max(LIMITES_CATALOGO.BUSCA_MAXIMA, 'Busca muito longa')
      .optional()
      .transform((texto) => texto || undefined),
    limite: z
      .number({ invalid_type_error: 'Informe um limite válido' })
      .int('Informe um limite inteiro')
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'O limite mínimo é 1')
      .max(LIMITES_CATALOGO.LIMITE_MAXIMO, `O limite máximo é ${LIMITES_CATALOGO.LIMITE_MAXIMO}`)
      .optional(),
  })
  .strict()
  .default({});

/** O patch é o do PUT de pessoa, sem as chaves que têm função própria. */
export const patchDaPessoaSchema = atualizarLeadBodySchema
  .omit({
    expectedUpdatedAt: true,
    ...Object.fromEntries(
      Object.keys(CHAVES_FORA_DA_EDICAO_PELA_API).map((chave) => [chave, true]),
    ),
  })
  .strict();

export const versaoSchema = z
  .object({ expectedUpdatedAt: atualizarLeadBodySchema.shape.expectedUpdatedAt })
  .strict()
  .default({});

export const tagsSchema = z
  .array(
    z
      .string({ invalid_type_error: 'Informe tags válidas' })
      .trim()
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe tags válidas'),
    { required_error: 'Informe as tags', invalid_type_error: 'Informe as tags numa lista' },
  )
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe ao menos uma tag');

export const criarOportunidadeSchema = criarOportunidadeBodySchema
  .pick({ titulo: true, valor: true })
  .extend({
    pipelineId: uuid('Informe o pipeline'),
    statusKey: criarOportunidadeBodySchema.shape.status,
  })
  .strict();

export const moverOportunidadeSchema = z
  .object({
    statusKey: mudarStatusBodySchema.shape.status,
    campos: mudarStatusBodySchema
      .pick({ motivoPerda: true, probabilidadeFechamento: true })
      .strict()
      .optional(),
    expectedUpdatedAt: mudarStatusBodySchema.shape.expectedUpdatedAt,
  })
  .strict();

export const registrarAtividadeSchema = criarAtividadeBodySchema
  .omit({ tipo: true })
  .extend({ tipoKey: criarAtividadeBodySchema.shape.tipo })
  .strict();

export const gerarLinkSchema = z
  .object({ oportunidadeId: uuid('Id de oportunidade inválido').optional() })
  .strict()
  .default({});

export const optOutSchema = z.object({ origem: canal }).strict();

/**
 * S1-E06: exatamente um entre `busca` (texto livre) e `ids` (os candidatos da
 * duplicidade). `limite` padrão e máximo vêm de `BUSCA_PARA_VINCULO`.
 */
export const buscarParaVinculoSchema = z
  .object({
    busca: z
      .string({ invalid_type_error: 'Informe a busca como texto' })
      .trim()
      .min(BUSCA_PARA_VINCULO.BUSCA_MIN_LENGTH, 'Informe ao menos 2 caracteres na busca')
      .optional(),
    ids: z
      .array(uuid('Id de pessoa inválido'))
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe ao menos um id')
      .max(BUSCA_PARA_VINCULO.IDS_MAXIMO, `Informe até ${BUSCA_PARA_VINCULO.IDS_MAXIMO} ids`)
      .optional(),
    limite: z
      .number({ invalid_type_error: 'Informe o limite como número' })
      .int()
      .min(BUSCA_PARA_VINCULO.LIMITE_MINIMO)
      .max(BUSCA_PARA_VINCULO.LIMITE_MAXIMO)
      .optional(),
  })
  .strict()
  .refine((valor) => (valor.busca === undefined) !== (valor.ids === undefined), {
    message: 'Informe a busca ou os ids, um dos dois',
  });
