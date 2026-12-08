/**
 * @file Schema Zod do corpo de gravação das promessas proibidas do dono (S1-C07, SEG-04): lista
 * de termos curtos, numa linha, sem HTML. Repetidos (sem diferenciar maiúscula e acento) são
 * regra do service.
 */
import { z } from 'zod';

import { LIMITES_DAS_PROMESSAS_DO_DONO as LIMITES } from '#modules/nucleo/atendimento/bot/regras/constants.js';

/** Tag HTML ou comentário; quebra de linha. O termo vai ao prompt como texto de uma linha. */
const PADRAO_PROIBIDO = /<\/?[a-zA-Z][^>]*>|<!--|[\r\n]/u;

const termo = z
  .string({ invalid_type_error: 'Cada promessa deve ser um texto.' })
  .trim()
  .min(
    LIMITES.CARACTERES_MIN,
    `Cada promessa tem de ${LIMITES.CARACTERES_MIN} a ${LIMITES.CARACTERES_MAX} caracteres.`,
  )
  .max(
    LIMITES.CARACTERES_MAX,
    `Cada promessa tem de ${LIMITES.CARACTERES_MIN} a ${LIMITES.CARACTERES_MAX} caracteres.`,
  )
  .refine((texto) => !PADRAO_PROIBIDO.test(texto), 'Use só texto numa linha, sem HTML.');

export const promessasBodySchema = z
  .object({
    promessas: z
      .array(termo, {
        required_error: 'Informe promessas.',
        invalid_type_error: 'Informe as promessas numa lista.',
      })
      .max(LIMITES.TERMOS, `Cadastre até ${LIMITES.TERMOS} promessas.`),
  })
  .strict();
