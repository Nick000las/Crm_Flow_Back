/**
 * @file Valida a estrutura de entrada de oportunidades, na área de CRM, antes da execução dos
 * casos de uso.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import { LIMITES_OPORTUNIDADE } from '../constants.js';

const titulo = z
  .string({ invalid_type_error: 'Informe um título válido' })
  .trim()
  .max(LIMITES_OPORTUNIDADE.TITULO, 'Título muito longo')
  .nullable()
  .optional();
const valor = z.number({ invalid_type_error: 'Informe um valor válido' }).nullable().optional();
const probabilidadeFechamento = z
  .number({ invalid_type_error: 'Informe um número válido' })
  .nullable()
  .optional();
const dataPrevistaFechamento = z.coerce
  .date({ invalid_type_error: 'Informe uma data válida' })
  .nullable()
  .optional();
const responsavelId = z
  .string({ invalid_type_error: 'Informe um responsável válido' })
  .uuid('Informe um responsável válido')
  .nullable()
  .optional();
const status = z
  .string({ required_error: 'Informe a etapa', invalid_type_error: 'Informe uma etapa válida' })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe a etapa')
  .max(TEXT_LIMITS.TEXTO_CURTO, 'Etapa inválida');
const motivoPerda = z
  .string({ invalid_type_error: 'Informe um motivo válido' })
  .max(TEXT_LIMITS.TEXTO_CURTO, 'Motivo da perda longo demais')
  .nullable()
  .optional();
const expectedUpdatedAt = z
  .string({
    required_error: 'Informe a versão que você está editando',
    invalid_type_error: 'Informe uma versão válida',
  })
  .datetime({ message: 'Informe uma versão válida', offset: true });

export const oportunidadeParamSchema = z.object({
  id: z.string({ required_error: 'Informe o negócio' }).uuid('Id de negócio inválido'),
});

// GET /crm/leads/:id/oportunidades — sem filtro, fora da lixeira.
export const listarOportunidadesQuerySchema = z.object({
  situacao: z.enum(['lixeira'], { errorMap: () => ({ message: 'Situação inválida' }) }).optional(),
});

// POST /crm/leads/:id/oportunidades — sem pipeline, o padrão; sem status, o primeiro aberto.
export const criarOportunidadeBodySchema = z
  .object({
    pipelineId: z.string().uuid('Id de funil inválido').optional(),
    status: status.optional(),
    titulo,
    valor,
    probabilidadeFechamento,
    dataPrevistaFechamento,
    motivoPerda,
    responsavelId,
  })
  .strict();

// PUT /crm/oportunidades/:id — parcial; a versão é obrigatória (P8).
export const editarOportunidadeBodySchema = z
  .object({
    titulo,
    valor,
    probabilidadeFechamento,
    dataPrevistaFechamento,
    responsavelId,
    expectedUpdatedAt,
  })
  .strict();

// POST /crm/oportunidades/:id/mover-funil (S2-015) — funil e etapa de destino. Aqui a versão
// antiga é 409: trocar de quadro por cima da mudança de outra pessoa a esconderia.
export const moverFunilBodySchema = z
  .object({
    pipelineId: z
      .string({ required_error: 'Escolha o funil', invalid_type_error: 'Escolha o funil' })
      .uuid('Id de funil inválido'),
    status,
    motivoPerda,
    probabilidadeFechamento,
    expectedUpdatedAt: expectedUpdatedAt.optional(),
  })
  .strict();

// PATCH /crm/oportunidades/:id/status — versão antiga grava e devolve `conflito: true` (P8).
// Trocar o status volta a probabilidade ao padrão (FC1); mandada aqui, ela vence.
export const mudarStatusBodySchema = z
  .object({
    status,
    motivoPerda,
    probabilidadeFechamento,
    expectedUpdatedAt: expectedUpdatedAt.optional(),
  })
  .strict();
