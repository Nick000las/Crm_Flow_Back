/**
 * @file Contratos de entrada da comissão (M7.4): cadastros, a comissão marcada na conta a receber,
 * a regra (`/regras`) e a lista de comissões.
 */
import { z } from 'zod';

import { paginacaoSchema } from '#shared/validators/index.js';

import {
  COMISSAO,
  ESTADOS_DA_COMISSAO,
  LIMITES,
  MENSAGENS_DA_COMISSAO,
  TIPOS_DE_CALCULO,
  TIPOS_DE_CLASSIFICACAO,
  VENCIMENTOS_DA_COMISSAO,
} from '../constants.js';
import {
  booleanoDaQuery,
  idSchema,
  naoNegativo,
  positivo,
  temAlgumCampo,
  texto,
  textoOpcional,
} from './campos.schema.js';

const ULTIMO_DIA_DO_MES = 31;
const TOLERANCIA = 1e-6;

/** @param {number} valor */
const emCentesimos = (valor) => Math.round(valor * COMISSAO.CENTESIMOS);

/** Percentual com até 2 casas. */
const percentual = z
  .number({ invalid_type_error: 'Informe o percentual', required_error: 'Informe o percentual' })
  .min(0, 'O percentual não pode ser negativo')
  .max(COMISSAO.PARTE_INTEIRA, 'O percentual vai até 100')
  .refine(
    (valor) => Math.abs(valor * COMISSAO.CENTESIMOS - emCentesimos(valor)) < TOLERANCIA,
    'Use até 2 casas no percentual',
  );
const percentualPositivo = percentual.refine((valor) => valor > 0, 'O percentual tem de ser maior que zero');

const tipoDeClassificacao = z.enum(Object.values(TIPOS_DE_CLASSIFICACAO), {
  errorMap: () => ({ message: 'Tipo deve ser especialidade ou convenio' }),
});

export const listarClassificacoesQuerySchema = z.object({
  tipo: tipoDeClassificacao.optional(),
  incluirArquivadas: booleanoDaQuery,
});

export const criarClassificacaoBodySchema = z.object({
  tipo: tipoDeClassificacao,
  nome: texto(LIMITES.NOME, 'o nome'),
});

export const editarClassificacaoBodySchema = z
  .object({ nome: texto(LIMITES.NOME, 'o nome').optional(), arquivada: z.boolean().optional() })
  .refine(temAlgumCampo, { message: 'Informe o que mudar' });

export const listarProfissionaisQuerySchema = z.object({ incluirArquivados: booleanoDaQuery });

const vinculosDoProfissional = {
  usuarioId: idSchema('o usuário').nullable().optional(),
  especialidadeId: idSchema('a especialidade').nullable().optional(),
};

export const criarProfissionalBodySchema = z.object({
  nome: texto(LIMITES.NOME, 'o nome'),
  ...vinculosDoProfissional,
});

export const editarProfissionalBodySchema = z
  .object({
    nome: texto(LIMITES.NOME, 'o nome').optional(),
    ...vinculosDoProfissional,
    arquivado: z.boolean().optional(),
  })
  .refine(temAlgumCampo, { message: 'Informe o que mudar' });

/** Quem recebe pela conta. Uma pessoa só leva a parte inteira; várias somam 100%. */
export const comissaoDaContaSchema = z
  .object({
    profissionais: z
      .array(z.object({ id: idSchema('o profissional'), parte: percentualPositivo.optional() }).strict())
      .min(1, 'Informe quem recebe')
      .max(COMISSAO.MAX_PROFISSIONAIS_POR_CONTA, 'Pessoas demais nesta conta'),
    custoCentavos: naoNegativo.default(0),
    convenioId: idSchema('o convênio').nullable().default(null),
  })
  .strict()
  .transform((comissao) => ({
    ...comissao,
    profissionais:
      comissao.profissionais.length === 1
        ? [{ parte: COMISSAO.PARTE_INTEIRA, ...comissao.profissionais[0] }]
        : comissao.profissionais,
  }))
  .superRefine(({ profissionais }, ctx) => {
    if (new Set(profissionais.map(({ id }) => id)).size < profissionais.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['profissionais'],
        message: MENSAGENS_DA_COMISSAO.PESSOA_REPETIDA,
      });
    }

    const soma = profissionais.reduce((total, { parte }) => total + emCentesimos(parte ?? 0), 0);

    if (
      soma !== emCentesimos(COMISSAO.PARTE_INTEIRA) ||
      profissionais.some(({ parte }) => parte === undefined)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['profissionais'],
        message: MENSAGENS_DA_COMISSAO.PARTES,
      });
    }
  });

const calculoSchema = z.discriminatedUnion('tipo', [
  z
    .object({
      tipo: z.literal(TIPOS_DE_CALCULO.PERCENTUAL),
      percentual: percentualPositivo,
      abaterCusto: z.boolean().optional(),
      taxaCartao: z.object({ credito: percentual, debito: percentual }).strict().optional(),
    })
    .strict(),
  z.object({ tipo: z.literal(TIPOS_DE_CALCULO.FIXO), valorCentavos: positivo }).strict(),
]);

const vencimentoSchema = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal(VENCIMENTOS_DA_COMISSAO.MESMO_DIA) }).strict(),
  z
    .object({
      tipo: z.literal(VENCIMENTOS_DA_COMISSAO.DIAS_DEPOIS),
      dias: z.number().int().min(1).max(COMISSAO.MAX_DIAS_DO_VENCIMENTO),
    })
    .strict(),
  z
    .object({
      tipo: z.literal(VENCIMENTOS_DA_COMISSAO.DIA_DO_MES_SEGUINTE),
      dia: z.number().int().min(1).max(ULTIMO_DIA_DO_MES),
    })
    .strict(),
]);

const limite = z.string().uuid('Id inválido').nullable().optional();

export const regraDeComissaoSchema = z
  .object({
    limites: z
      .object({
        profissionalId: limite,
        especialidadeId: limite,
        convenioId: limite,
        categoriaId: limite,
      })
      .strict()
      .default({}),
    calculo: calculoSchema,
    vencimento: vencimentoSchema,
  })
  .strict();

export const listarComissoesQuerySchema = paginacaoSchema.extend({
  profissionalId: idSchema('o profissional').optional(),
  estado: z.enum(Object.values(ESTADOS_DA_COMISSAO)).optional(),
});

export const resolverComissaoBodySchema = z.object({
  observacao: textoOpcional(LIMITES.OBSERVACAO, 'Observação'),
});
