/**
 * @file PUT /crm/configuracoes/inatividade — `{ status: { <key>: dias | null } }`.
 */
import { z } from 'zod';

import { LIST_LIMITS, TEXT_LIMITS } from '#shared/constants/index.js';

import { DIAS_ESFRIAR } from '../constants.js';

// Lead esfriando (M9). Forma só: se a key existe e se o status esfria
// (categoria aberta) é regra por tenant (`inatividade.service.js`).

/** Dias até esfriar (`null` desliga); reaproveitado no PUT de status do pipeline. */
export const diasParaEsfriarSchema = z
  .number({ invalid_type_error: 'Informe os dias como número (ou null para desligar)' })
  .int('Os dias devem ser um número inteiro')
  .min(DIAS_ESFRIAR.MIN, `Use no mínimo ${DIAS_ESFRIAR.MIN} dia`)
  .max(DIAS_ESFRIAR.MAX, `Use no máximo ${DIAS_ESFRIAR.MAX} dias`)
  .nullable();

/** `?pipelineId=` do GET e do PUT; sem ele, o pipeline padrão. */
export const inatividadeQuerySchema = z.object({
  pipelineId: z.string().uuid('Id de funil inválido').optional(),
});

/** PUT /crm/configuracoes/inatividade — `{ status: { <key>: dias | null } }`. */
export const salvarInatividadeBodySchema = z
  .object({
    status: z
      .record(
        z.string().min(1).max(TEXT_LIMITS.TEXTO_CURTO, 'Etapa inválida'),
        diasParaEsfriarSchema,
      )
      .refine((mapa) => Object.keys(mapa).length > 0, 'Informe ao menos uma etapa')
      .refine((mapa) => Object.keys(mapa).length <= LIST_LIMITS.MEDIA, 'Etapas demais'),
  })
  .strict();
