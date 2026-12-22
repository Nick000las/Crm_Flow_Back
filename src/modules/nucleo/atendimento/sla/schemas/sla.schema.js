/** @file Valida o corpo de `PUT /atendimento/sla` (S3-C04, S3-C05). */
import { z } from 'zod';

import { LIMITES_DO_SLA, MENSAGENS_DO_SLA as M } from '../constants.js';

export const slaBodySchema = z
  .object({
    prazoMinutos: z
      .number({ required_error: M.PRAZO_INVALIDO, invalid_type_error: M.PRAZO_INVALIDO })
      .int(M.PRAZO_INVALIDO)
      .min(LIMITES_DO_SLA.PRAZO_MINIMO, M.PRAZO_INVALIDO)
      .max(LIMITES_DO_SLA.PRAZO_MAXIMO, M.PRAZO_INVALIDO)
      .nullable(),
    reencaminhar: z.boolean().default(false),
    maxReencaminhamentos: z
      .number({ invalid_type_error: M.MAXIMO_INVALIDO })
      .int(M.MAXIMO_INVALIDO)
      .min(LIMITES_DO_SLA.REENCAMINHAMENTOS_MINIMO, M.MAXIMO_INVALIDO)
      .max(LIMITES_DO_SLA.REENCAMINHAMENTOS_MAXIMO, M.MAXIMO_INVALIDO)
      .default(LIMITES_DO_SLA.REENCAMINHAMENTOS_MINIMO),
  })
  .strict();
