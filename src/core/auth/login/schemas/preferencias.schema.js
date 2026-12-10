/**
 * @file Schema Zod da gravação parcial das preferências de interface do usuário
 * (`PUT /auth/preferencias`). Só valida formato e limites; a mescla com o que já
 * está salvo fica no repository.
 */
import { z } from 'zod';

import { PREFERENCIAS_INTERFACE } from '#core/auth/constants.js';

const CORPO_VAZIO = 'Informe ao menos uma preferência';

const grupoAbertoSchema = z
  .string({ invalid_type_error: 'Grupo inválido' })
  .min(1, 'Grupo inválido')
  .max(
    PREFERENCIAS_INTERFACE.MAX_TAMANHO_GRUPO,
    `Cada grupo tem no máximo ${PREFERENCIAS_INTERFACE.MAX_TAMANHO_GRUPO} caracteres`,
  );

const menuSchema = z
  .object({
    recolhido: z.boolean({ invalid_type_error: 'Informe verdadeiro ou falso' }).optional(),
    gruposAbertos: z
      .array(grupoAbertoSchema, { invalid_type_error: 'Informe uma lista de grupos' })
      .max(
        PREFERENCIAS_INTERFACE.MAX_GRUPOS_ABERTOS,
        `No máximo ${PREFERENCIAS_INTERFACE.MAX_GRUPOS_ABERTOS} grupos abertos`,
      )
      // Repetir o mesmo grupo não muda nada na tela: grava uma vez só.
      .transform((grupos) => [...new Set(grupos)])
      .optional(),
  })
  .strict()
  .refine((menu) => Object.keys(menu).length > 0, CORPO_VAZIO);

/**
 * Parcial: só as chaves enviadas mudam. Chave desconhecida em qualquer nível
 * é rejeitada, para o front não gravar lixo achando que salvou.
 */
export const atualizarPreferenciasBodySchema = z
  .object({ menu: menuSchema.optional() }, { invalid_type_error: CORPO_VAZIO })
  .strict()
  .refine((corpo) => Object.keys(corpo).length > 0, CORPO_VAZIO);
