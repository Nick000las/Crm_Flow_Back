/**
 * @file Valida a regra de agendamento (AG-06): antecedência mínima e máxima e limite por dia.
 */
import { z } from 'zod';

import { LIMITES_AGENDA } from '../constants.js';
import { uuid } from './comum.schema.js';

export const recursoDaRegraParamSchema = z.object({ id: uuid('Id de recurso inválido') });

/** A regra inteira de um escopo: `null` em máxima e limite = sem limite. */
export const definirRegraBodySchema = z
  .object({
    antecedenciaMinimaMinutos: z
      .number({ required_error: 'Informe a antecedência mínima em minutos' })
      .int('Informe a antecedência em minutos inteiros')
      .min(0, 'A antecedência mínima não pode ser negativa')
      .max(LIMITES_AGENDA.ANTECEDENCIA_MINIMA_MAXIMA_MINUTOS, 'Antecedência mínima acima de 1 ano'),
    antecedenciaMaximaDias: z
      .number({ invalid_type_error: 'Informe a antecedência máxima em dias ou deixe vazio' })
      .int('Informe a antecedência em dias inteiros')
      .min(1, 'A antecedência máxima é de, no mínimo, 1 dia')
      .max(LIMITES_AGENDA.ANTECEDENCIA_MAXIMA_DIAS_TETO, 'Antecedência máxima acima de 2 anos')
      .nullable(),
    limitePorDia: z
      .number({ invalid_type_error: 'Informe o limite por dia ou deixe vazio' })
      .int('Informe o limite em número inteiro')
      .min(1, 'O limite por dia é de, no mínimo, 1')
      .max(LIMITES_AGENDA.LIMITE_POR_DIA_TETO, 'Limite por dia acima do permitido')
      .nullable(),
  })
  .strict();
