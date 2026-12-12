/**
 * @file Valida a entrada das rotas de recursos da agenda (profissional, sala e unidade).
 */
import { z } from 'zod';

import { TIPOS_RECURSO } from '../constants.js';
import {
  algumCampo,
  ativoSchema,
  booleanoDaQuery,
  buscaSchema,
  descricaoSchema,
  MENSAGEM_ALGUM_CAMPO,
  nomeSchema,
  paginacaoSchema,
  uuid,
} from './comum.schema.js';

const tipo = z.enum(Object.values(TIPOS_RECURSO), {
  errorMap: () => ({ message: 'Use profissional, sala ou unidade' }),
});
const usuarioId = uuid('Id de usuário inválido').nullable();
const unidadeId = uuid('Id de unidade inválido').nullable();

export const recursoIdParamSchema = z.object({ id: uuid('Id de recurso inválido') });

export const criarRecursoBodySchema = z
  .object({
    tipo,
    nome: nomeSchema,
    descricao: descricaoSchema.optional().default(null),
    usuarioId: usuarioId.optional().default(null),
    unidadeId: unidadeId.optional().default(null),
    ativo: ativoSchema.default(true),
  })
  .strict();

/** O tipo não muda depois de criado: reservas e regras dependem dele. */
export const editarRecursoBodySchema = z
  .object({
    nome: nomeSchema.optional(),
    descricao: descricaoSchema.optional(),
    usuarioId: usuarioId.optional(),
    unidadeId: unidadeId.optional(),
    ativo: ativoSchema.optional(),
  })
  .strict()
  .refine(algumCampo, MENSAGEM_ALGUM_CAMPO);

export const listarRecursosQuerySchema = z.object({
  tipo: tipo.optional(),
  ativo: booleanoDaQuery,
  busca: buscaSchema,
  ...paginacaoSchema,
});
