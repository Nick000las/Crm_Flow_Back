/**
 * @file Schema Zod dos textos automáticos (S1-C09): só o formato. Limites, HTML e o par
 * texto e horas da inatividade são do service (400 com o campo).
 */
import { z } from 'zod';

const texto = (campo) =>
  z.string({
    required_error: `Informe ${campo} como texto (vazio desliga)`,
    invalid_type_error: `Informe ${campo} como texto (vazio desliga)`,
  });

export const textosAutomaticosBodySchema = z
  .object({
    boasVindas: texto('boasVindas'),
    foraDoHorario: texto('foraDoHorario'),
    inatividade: texto('inatividade'),
    inatividadeHoras: z
      .number({ invalid_type_error: 'inatividadeHoras deve ser um número inteiro ou null' })
      .int('inatividadeHoras deve ser um número inteiro ou null')
      .nullable(),
  })
  .strict();
