/**
 * @file Schemas Zod das rotas da pesquisa de satisfação (S2-F04): a configuração (liga/desliga e
 * texto, com a versão lida para a trava otimista do S2-A18), o período do resumo e o id da conversa.
 */
import { z } from 'zod';

import { pesquisaSchema } from '../configuracao.js';
import { PERIODO_PADRAO, PERIODOS_DO_RESUMO } from '../constants.js';

export const salvarPesquisaBodySchema = pesquisaSchema
  .extend({ versaoAtual: z.number().int().min(0).optional() })
  .strict();

export const resumoDaPesquisaQuerySchema = z
  .object({
    dias: z.coerce
      .number()
      .int()
      .refine((dias) => PERIODOS_DO_RESUMO.includes(dias), 'Período inválido')
      .default(PERIODO_PADRAO),
  })
  .strict();

export const conversaDaPesquisaParamSchema = z
  .object({
    conversaId: z.string().uuid('Conversa inválida'),
  })
  .strict();
