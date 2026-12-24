/**
 * @file Valida a estrutura de entrada de listas, na área de CRM, antes da execução dos casos de
 * uso.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import {
  LIMITES_DE_ENTRADA,
  LIMITES_OPORTUNIDADE,
  LISTA_CATEGORIAS_STATUS,
  LISTA_TIPOS_LISTA,
  PADRAO_COR,
  TEXTO_PUBLICO_DA_ETAPA_MAXIMO,
} from '../constants.js';
import { diasParaEsfriarSchema } from './inatividade.schema.js';

const PROBABILIDADE_MINIMA = 0;

const enumDe = (valores, mensagem) =>
  z.enum(/** @type {[string, ...string[]]} */ ([...valores]), {
    errorMap: () => ({ message: mensagem }),
  });

const nome = z
  .string({
    required_error: 'Informe o nome da opção',
    invalid_type_error: 'Informe um nome válido',
  })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o nome da opção')
  .max(TEXT_LIMITS.NOME, 'Nome da opção longo demais');

const cor = z
  .string({ invalid_type_error: 'Informe uma cor válida' })
  .regex(PADRAO_COR, 'Use uma cor no formato #RRGGBB')
  .nullable();

const categoria = enumDe(
  LISTA_CATEGORIAS_STATUS,
  `Categoria deve ser uma de: ${LISTA_CATEGORIAS_STATUS.join(', ')}`,
);

export const tipoListaParamSchema = z.object({
  tipo: enumDe(LISTA_TIPOS_LISTA, `Lista deve ser uma de: ${LISTA_TIPOS_LISTA.join(', ')}`),
});

export const opcaoParamSchema = tipoListaParamSchema.extend({
  id: z.string({ required_error: 'Informe o id da opção' }).uuid('Id de opção inválido'),
});

// Probabilidade padrão do status (FC1): só status; ganho e perdido são fixos.
const probabilidadePadrao = z
  .number({ invalid_type_error: 'Informe um número de 0 a 100' })
  .int('Informe um número inteiro de 0 a 100')
  .min(PROBABILIDADE_MINIMA, 'Informe um número de 0 a 100')
  .max(LIMITES_OPORTUNIDADE.PROBABILIDADE_MAXIMA, 'Informe um número de 0 a 100');

// POST /crm/configuracoes/listas/:tipo — `category` só (e sempre) em status.
export const criarOpcaoBodySchema = z
  .object({
    label: nome,
    color: cor.optional(),
    category: categoria.optional(),
    probabilidadePadrao: probabilidadePadrao.optional(),
    staleDays: diasParaEsfriarSchema.optional(),
  })
  .strict();

// PUT /crm/configuracoes/listas/:tipo/:id — parcial; `color: null` limpa.
// S3-D05 (CRM-09): o que o cliente pode ouvir sobre a etapa. Vazio ou `null` apaga. Só etapa.
const textoPublico = z
  .string({ invalid_type_error: 'Informe um texto válido' })
  .trim()
  .max(TEXTO_PUBLICO_DA_ETAPA_MAXIMO, `Use até ${TEXTO_PUBLICO_DA_ETAPA_MAXIMO} caracteres`)
  .nullable()
  .transform((texto) => texto || null);

export const atualizarOpcaoBodySchema = z
  .object({
    label: nome.optional(),
    color: cor.optional(),
    category: categoria.optional(),
    probabilidadePadrao: probabilidadePadrao.optional(),
    staleDays: diasParaEsfriarSchema.optional(),
    textoPublico: textoPublico.optional(),
    ativo: z.boolean({ invalid_type_error: 'Informe verdadeiro ou falso' }).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Informe ao menos uma mudança');

// PUT /crm/configuracoes/listas/:tipo/ordem — todas as opções da lista.
export const reordenarListaBodySchema = z.object({
  ids: z
    .array(z.string().uuid('Id de opção inválido'))
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe a ordem das opções')
    .max(LIMITES_DE_ENTRADA.ORDEM_DA_LISTA, 'Opções demais'),
});
