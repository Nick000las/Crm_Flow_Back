/**
 * @file Valida a entrada das rotas de serviços da agenda (duração, intervalo e quem atende).
 */
import { z } from 'zod';

import { LIMITES_AGENDA } from '../constants.js';
import {
  algumCampo,
  ativoSchema,
  booleanoDaQuery,
  buscaSchema,
  descricaoSchema,
  MENSAGEM_ALGUM_CAMPO,
  nomeSchema,
  paginacaoSchema,
  textoOpcionalSchema,
  uuid,
} from './comum.schema.js';

const duracaoMinutos = z
  .number({
    required_error: 'Informe a duração em minutos',
    invalid_type_error: 'Informe a duração em minutos',
  })
  .int('Informe a duração em minutos inteiros')
  .min(
    LIMITES_AGENDA.DURACAO_MINIMA_MINUTOS,
    `A duração mínima é de ${LIMITES_AGENDA.DURACAO_MINIMA_MINUTOS} minutos`,
  )
  .max(LIMITES_AGENDA.DURACAO_MAXIMA_MINUTOS, 'A duração máxima é de 24 horas');

const intervaloMinutos = z
  .number({ invalid_type_error: 'Informe o intervalo em minutos' })
  .int('Informe o intervalo em minutos inteiros')
  .min(0, 'O intervalo não pode ser negativo')
  .max(LIMITES_AGENDA.INTERVALO_MAXIMO_MINUTOS, 'O intervalo máximo é de 8 horas');

const instrucoesDePreparo = textoOpcionalSchema(
  LIMITES_AGENDA.INSTRUCOES_DE_PREPARO_MAXIMAS,
  'Informe as instruções de preparo',
);

export const servicoIdParamSchema = z.object({ id: uuid('Id de serviço inválido') });

export const criarServicoBodySchema = z
  .object({
    nome: nomeSchema,
    descricao: descricaoSchema.optional().default(null),
    instrucoesDePreparo: instrucoesDePreparo.optional().default(null),
    duracaoMinutos,
    intervaloMinutos: intervaloMinutos.default(0),
    ativo: ativoSchema.default(true),
  })
  .strict();

export const editarServicoBodySchema = z
  .object({
    nome: nomeSchema.optional(),
    descricao: descricaoSchema.optional(),
    instrucoesDePreparo: instrucoesDePreparo.optional(),
    duracaoMinutos: duracaoMinutos.optional(),
    intervaloMinutos: intervaloMinutos.optional(),
    ativo: ativoSchema.optional(),
  })
  .strict()
  .refine(algumCampo, MENSAGEM_ALGUM_CAMPO);

export const listarServicosQuerySchema = z.object({
  ativo: booleanoDaQuery,
  busca: buscaSchema,
  recursoId: uuid('Id de recurso inválido').optional(),
  ...paginacaoSchema,
});

/** Troca a lista inteira de quem atende o serviço. Lista vazia = ninguém atende. */
export const definirRecursosDoServicoBodySchema = z
  .object({
    recursoIds: z
      .array(uuid('Id de recurso inválido'), { required_error: 'Informe os recursos' })
      .max(LIMITES_AGENDA.RECURSOS_POR_SERVICO_MAXIMO, 'Recursos demais para um serviço'),
  })
  .strict();
