/**
 * @file Valida a estrutura de entrada de pipelines, na área de CRM, antes da execução dos casos
 * de uso.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import { LIMITES_CONFIG_FUNIS, REGRAS_DONO_ATENDIMENTO, TIPOS_PIPELINE } from '../constants.js';

const enumDe = (valores, mensagem) =>
  z.enum(/** @type {[string, ...string[]]} */ ([...valores]), {
    errorMap: () => ({ message: mensagem }),
  });

const id = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

const nome = z
  .string({
    required_error: 'Informe o nome do funil',
    invalid_type_error: 'Informe um nome válido',
  })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o nome do funil')
  .max(TEXT_LIMITS.NOME, 'Nome do funil longo demais');

export const pipelineParamSchema = z.object({ id: id('Id de funil inválido') });

export const statusParamSchema = pipelineParamSchema.extend({
  opcaoId: id('Id de etapa inválido'),
});

// POST /crm/configuracoes/pipelines — `{ nome, modeloId }` (modelo de funil, S2-008) ou, por
// compatibilidade, `{ nome, tipo }`. Um dos dois, nunca os dois.
export const criarPipelineBodySchema = z
  .object({
    nome,
    modeloId: z
      .string({ invalid_type_error: 'Escolha um modelo de funil' })
      .trim()
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Escolha um modelo de funil')
      .max(LIMITES_CONFIG_FUNIS.MAX_ID_MODELO, 'Modelo de funil inválido')
      .optional(),
    tipo: enumDe(
      Object.values(TIPOS_PIPELINE),
      'Tipo deve ser vendas (sales) ou atendimento (service)',
    ).optional(),
  })
  .strict()
  .refine(
    (body) => (body.modeloId === undefined) !== (body.tipo === undefined),
    'Escolha um modelo de funil (modeloId), ou informe o tipo, mas não os dois',
  );

// PUT /crm/configuracoes/pipelines/:id — parcial; a automação também.
export const atualizarPipelineBodySchema = z
  .object({
    nome: nome.optional(),
    ativo: z.boolean({ invalid_type_error: 'Informe verdadeiro ou falso' }).optional(),
    visivelOperador: z.boolean({ invalid_type_error: 'Informe verdadeiro ou falso' }).optional(),
    // Liga ou desliga a etapa Entrada do funil (S2-016).
    entradaAtiva: z.boolean({ invalid_type_error: 'Informe verdadeiro ou falso' }).optional(),
    automacao: z
      .object({
        ativa: z.boolean({ invalid_type_error: 'Informe verdadeiro ou falso' }).optional(),
        origemId: id('Id de funil inválido').nullable().optional(),
        statusInicial: z
          .string()
          .max(TEXT_LIMITS.TEXTO_CURTO, 'Etapa inválida')
          .nullable()
          .optional(),
        regraDoDono: enumDe(
          Object.values(REGRAS_DONO_ATENDIMENTO),
          `Regra deve ser uma de: ${Object.values(REGRAS_DONO_ATENDIMENTO).join(', ')}`,
        ).optional(),
        donoId: id('Id de usuário inválido').nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Informe ao menos uma mudança');

// POST /crm/configuracoes/pipelines/:id/status/:opcaoId/mover-negocios — destino do mesmo funil.
// `campos.motivoPerda` é exigido pelo service quando o destino é perdido.
export const moverNegociosBodySchema = z
  .object({
    destinoOpcaoId: id('Escolha a etapa de destino'),
    campos: z
      .object({
        motivoPerda: z
          .string({ invalid_type_error: 'Informe um motivo válido' })
          .trim()
          .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o motivo da perda')
          .max(TEXT_LIMITS.TEXTO_CURTO, 'Motivo da perda longo demais')
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
