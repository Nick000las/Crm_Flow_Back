/**
 * @file Corpo do PUT dos gatilhos de etapa (S2-A09): a lista inteira e a versão lida (trava
 * otimista do S2-A18). O formato de cada item é conferido no service, com os índices do corpo.
 */
import { z } from 'zod';

export const salvarGatilhosBodySchema = z
  .object({
    etapas: z.array(z.unknown(), {
      required_error: 'Envie a lista de etapas',
      invalid_type_error: 'Envie a lista de etapas',
    }),
    versaoAtual: z.number().int().min(0).optional(),
  })
  .strict();
