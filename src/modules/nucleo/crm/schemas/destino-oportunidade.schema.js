/**
 * @file Schemas Zod da configuração do destino da oportunidade do Assistente (S1-B07/S1-B08).
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import { ACOES_COM_DESTINO_ROTULADAS } from '../constants.js';

const ACOES = /** @type {[string, ...string[]]} */ (
  ACOES_COM_DESTINO_ROTULADAS.map((item) => item.acao)
);

/** `:acao` das rotas de destino: só as ações com destino configurável (D-C3-5). */
export const acaoDoDestinoParamSchema = z
  .object({
    acao: z.enum(ACOES, {
      errorMap: () => ({ message: `Use uma destas ações: ${ACOES.join(', ')}` }),
    }),
  })
  .strict();

/** PUT `/crm/configuracoes/assistente/destinos/:acao`: `{ pipelineId, statusKey }`. */
export const salvarDestinoBodySchema = z
  .object({
    pipelineId: z.string({ required_error: 'Informe o funil' }).uuid('Id de funil inválido'),
    statusKey: z
      .string({ required_error: 'Informe a etapa', invalid_type_error: 'Informe a etapa' })
      .trim()
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe a etapa')
      .max(TEXT_LIMITS.TEXTO_CURTO, 'Etapa inválida'),
  })
  .strict();
