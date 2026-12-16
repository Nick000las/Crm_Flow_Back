/** @file Valida a entrada das rotas da assinatura do atendente (S2-G08). */
import { z } from 'zod';

/** Corpo de `PUT /atendimento/assinatura` (DONO): o padrão do tenant. */
export const padraoDaAssinaturaSchema = z
  .object({
    ativa: z.boolean({
      required_error: 'Informe se a assinatura vale por padrão',
      invalid_type_error: 'Informe verdadeiro ou falso',
    }),
  })
  .strict();

/** Corpo de `PUT /atendimento/assinatura/minha`: `null` volta a seguir o padrão do tenant. */
export const preferenciaDaAssinaturaSchema = z
  .object({
    ativa: z.boolean({ invalid_type_error: 'Informe verdadeiro, falso ou nulo' }).nullable(),
  })
  .strict();
