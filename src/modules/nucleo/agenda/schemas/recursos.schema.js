/**
 * @file Valida a entrada das rotas de recursos da agenda (profissional, sala e unidade).
 */
import { z } from 'zod';

import { LIMITES_AGENDA, TIPOS_RECURSO } from '../constants.js';
import {
  algumCampo,
  ativoSchema,
  booleanoDaQuery,
  buscaSchema,
  descricaoSchema,
  linkDoMapaSchema,
  MENSAGEM_ALGUM_CAMPO,
  nomeSchema,
  paginacaoSchema,
  textoOpcionalSchema,
  uuid,
} from './comum.schema.js';

const endereco = textoOpcionalSchema(LIMITES_AGENDA.ENDERECO_MAXIMO, 'Informe um endereço válido');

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
    endereco: endereco.optional().default(null),
    linkDoMapa: linkDoMapaSchema.optional().default(null),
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
    endereco: endereco.optional(),
    linkDoMapa: linkDoMapaSchema.optional(),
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
