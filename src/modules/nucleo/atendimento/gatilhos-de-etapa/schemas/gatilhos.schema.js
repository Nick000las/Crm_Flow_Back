/**
 * @file Corpo do PUT dos gatilhos de etapa (S2-A09): a lista inteira e a versão lida (trava
 * otimista do S2-A18). O formato de cada item é conferido no service, com os índices do corpo.
 */
import { z } from 'zod';

import { LIST_LIMITS } from '#shared/constants/index.js';

export const salvarGatilhosBodySchema = z
  .object({
    etapas: z
      .array(z.unknown(), {
        required_error: 'Envie a lista de etapas',
        invalid_type_error: 'Envie a lista de etapas',
      })
      .max(LIST_LIMITS.GRANDE, 'A lista tem etapas demais'),
    versaoAtual: z.number().int().min(0).optional(),
  })
  .strict();
