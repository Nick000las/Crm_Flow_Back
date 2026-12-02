/**
 * @file Schemas Zod para consulta e limites de uso de IA.
 */
import { z } from 'zod';

import { USO_IA } from '../constants.js';

// Query e corpo das rotas do uso de IA. `mes` é opcional (padrão: o mês atual
// no fuso da empresa); o teto é inteiro em centavos ou `null` (sem teto).

const MENSAGEM_MES = 'Mês inválido: use o formato AAAA-MM.';

export const usoIaQuerySchema = z.object({
  mes: z.string().regex(USO_IA.FORMATO_DO_MES, MENSAGEM_MES).optional(),
});

export const tenantIdParamSchema = z.object({ tenantId: z.string().uuid() });

export const tetoIaBodySchema = z
  .object({
    tetoCentavos: z
      .number({
        required_error: 'Informe o teto em centavos, ou null para tirar o teto',
        invalid_type_error: 'Use um número inteiro, ou null',
      })
      .int('Use um número inteiro de centavos')
      .min(0, 'O teto não pode ser negativo')
      .max(USO_IA.TETO_MAXIMO_CENTAVOS, 'Teto acima do limite')
      .nullable(),
  })
  .strict();
