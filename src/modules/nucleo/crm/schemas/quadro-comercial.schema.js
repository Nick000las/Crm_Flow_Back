/**
 * @file Card com pessoa nova: o formulário de Novo lead, sem status (é a coluna).
 */
import { z } from 'zod';

import { LIST_LIMITS } from '#shared/constants/index.js';

import {
  DIRECOES_DE_ORDEM,
  LISTA_CATEGORIAS_STATUS,
  ORDEM_PADRAO_DO_QUADRO,
  ORDENS_DO_QUADRO,
} from '../constants.js';
import { criarLeadBodySchema } from './leads.schema.js';
import { filtroLeadsSchema } from './leads-search.schema.js';
import { criarOportunidadeBodySchema, mudarStatusBodySchema } from './oportunidades.schema.js';

/**
 * O mesmo filtro da tabela. `situacao` não entra: o quadro só tem cards ativos (P9). A chave
 * `categoriaDaEtapa` é só do quadro (S2-014): limita os cards às etapas dessas categorias
 * (`ganho`, `perdido`, `aberto`). Sem ela, nada muda.
 */
export const filtroDoQuadroSchema = filtroLeadsSchema.omit({ situacao: true }).extend({
  categoriaDaEtapa: z
    .array(z.enum(/** @type {[string, ...string[]]} */ (LISTA_CATEGORIAS_STATUS)), {
      invalid_type_error: 'Informe as categorias da etapa em uma lista',
    })
    .min(1, 'Informe ao menos uma categoria da etapa')
    .max(LIST_LIMITS.PEQUENA, 'Categorias demais')
    .optional(),
});

export const ordemDoQuadroSchema = z
  .object({
    campo: z
      .enum(/** @type {[string, ...string[]]} */ (Object.keys(ORDENS_DO_QUADRO)), {
        errorMap: () => ({ message: 'Escolha uma ordenação válida' }),
      })
      .default(ORDEM_PADRAO_DO_QUADRO.campo),
    direcao: z
      .enum(/** @type {[string, ...string[]]} */ (Object.values(DIRECOES_DE_ORDEM)), {
        errorMap: () => ({ message: 'Direção deve ser asc ou desc' }),
      })
      .default(ORDEM_PADRAO_DO_QUADRO.direcao),
  })
  .strict();

/** O que o arraste grava junto com o status, para o formulário de campos faltantes. */
export const camposDoMoverSchema = mudarStatusBodySchema
  .pick({ motivoPerda: true, probabilidadeFechamento: true })
  .strict();

/** Card em pessoa existente: uma oportunidade nova para ela. */
export const cardDePessoaExistenteSchema = criarOportunidadeBodySchema
  .omit({ pipelineId: true, status: true })
  .extend({ leadId: z.string().uuid('Id de lead inválido') });

/** Card com pessoa nova: o formulário de Novo lead, sem status (é a coluna). */
export const cardDePessoaNovaSchema = criarLeadBodySchema;
