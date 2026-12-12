/**
 * @file Campos de texto do multipart de POST /crm/import/validate. `mapeamento` chega como
 * string JSON (multipart não tem objeto aninhado): `{ "Nome da coluna na planilha":
 * "chaveDoCampo" }`.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import {
  ESTRATEGIAS_DUPLICATA,
  FORMATOS_EXPORTACAO,
  LISTA_BASES_LEGAIS,
  LISTA_FORMATOS_EXPORTACAO,
  ROTULO_SITUACAO_OPORTUNIDADE,
  SITUACOES_LEAD,
  SITUACOES_TAREFA,
  TIPOS_EXPORTACAO,
} from '../constants.js';
import { filtroLeadsSchema } from './leads-search.schema.js';

/**
 * Campos de texto do multipart de POST /crm/import/validate. `mapeamento`
 * chega como string JSON (multipart não tem objeto aninhado):
 * `{ "Nome da coluna na planilha": "chaveDoCampo" }`.
 */
export const validarImportacaoCamposSchema = z.object({
  mapeamento: z
    .string({ required_error: 'Informe o mapeamento das colunas' })
    .transform((texto, ctx) => {
      try {
        return JSON.parse(texto);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Mapeamento deve ser um JSON válido',
        });

        return z.NEVER;
      }
    })
    .pipe(
      z
        .record(z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH))
        .refine((mapa) => Object.keys(mapa).length > 0, 'Mapeie ao menos uma coluna'),
    ),
  estrategiaDuplicata: z.enum(ESTRATEGIAS_DUPLICATA, {
    required_error: 'Informe o que fazer com leads duplicados',
    invalid_type_error: 'Estratégia de duplicata inválida',
  }),
  // M15 (flag `crm.lgpd`): base legal do lote inteiro — vale nas linhas sem
  // base legal própria. Vazio no multipart = não informada.
  baseLegalLote: z.preprocess(
    (valor) => (valor === '' ? undefined : valor),
    z
      .enum(/** @type {[string, ...string[]]} */ ([...LISTA_BASES_LEGAIS]), {
        errorMap: () => ({
          message: `Base legal deve ser uma de: ${LISTA_BASES_LEGAIS.join(', ')}`,
        }),
      })
      .optional(),
  ),
});

// POST /crm/import/:jobId/confirm (M7) — body opcional: a ação de cada
// linha duplicada apontada no validate (`{ "12": "atualizar" }`).
export const confirmarImportacaoBodySchema = z
  .object({
    acoes: z
      .record(
        z.string().regex(/^\d+$/, 'Informe o número da linha'),
        z.enum(ESTRATEGIAS_DUPLICATA, {
          errorMap: () => ({ message: 'Ação deve ser pular, atualizar ou criar' }),
        }),
      )
      .optional(),
  })
  .strict();

export const importJobIdParamSchema = z.object({
  jobId: z
    .string({ required_error: 'Informe o id da importação' })
    .uuid('Id de importação inválido'),
});

const formatoSchema = z
  .enum(/** @type {[string, ...string[]]} */ ([...LISTA_FORMATOS_EXPORTACAO]), {
    errorMap: () => ({
      message: `Formato deve ser um de: ${LISTA_FORMATOS_EXPORTACAO.join(', ')}`,
    }),
  })
  .default(FORMATOS_EXPORTACAO.XLSX);

const colunasSchema = z
  .array(z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH))
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Escolha ao menos uma coluna')
  .optional();

const idOpcional = (mensagem) => z.string().uuid(mensagem).optional();
const instanteOpcional = z.coerce.date({ invalid_type_error: 'Informe uma data válida' }).optional();

// M5 (decisões do dono em 12/12): os filtros de cada tipo. Sem filtro, sai
// tudo o que o usuário vê, até o limite de linhas.
export const exportarOportunidadesBodySchema = z
  .object({
    colunas: colunasSchema,
    formato: formatoSchema,
    filtro: z
      .object({
        pipelineId: idOpcional('Id de pipeline inválido'),
        status: z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).optional(),
        situacao: z
          .enum(/** @type {[string, ...string[]]} */ (Object.keys(ROTULO_SITUACAO_OPORTUNIDADE)))
          .optional(),
        responsavelId: idOpcional('Id de responsável inválido'),
        criadoDe: instanteOpcional,
        criadoAte: instanteOpcional,
      })
      .strict()
      .optional(),
  })
  .strict();

export const exportarTarefasBodySchema = z
  .object({
    colunas: colunasSchema,
    formato: formatoSchema,
    filtro: z
      .object({
        tipo: z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH).optional(),
        situacao: z
          .enum(/** @type {[string, ...string[]]} */ (Object.values(SITUACOES_TAREFA)))
          .optional(),
        autorId: idOpcional('Id de autor inválido'),
        agendadaDe: instanteOpcional,
        agendadaAte: instanteOpcional,
      })
      .strict()
      .optional(),
  })
  .strict();

export const colunasDaExportacaoQuerySchema = z.object({
  tipo: z.enum([TIPOS_EXPORTACAO.OPORTUNIDADES, TIPOS_EXPORTACAO.TAREFAS], {
    errorMap: () => ({ message: 'Tipo deve ser oportunidades ou tarefas' }),
  }),
});

export const permissaoDeExportarParamSchema = z.object({
  usuarioId: z.string().uuid('Id de usuário inválido'),
});

export const permissaoDeExportarBodySchema = z
  .object({ podeExportar: z.boolean({ required_error: 'Informe podeExportar' }) })
  .strict();

export const exportarLeadsBodySchema = z.object({
  // Omitidas (M10, `crm.massa`): as colunas da tabela do usuário — o service
  // resolve pelo layout; sem a flag, continua obrigatório escolher.
  colunas: z
    .array(z.string().min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH))
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Escolha ao menos uma coluna')
    .optional(),
  // `csv` (M10) exige `crm.massa`.
  formato: z
    .enum(/** @type {[string, ...string[]]} */ ([...LISTA_FORMATOS_EXPORTACAO]), {
      errorMap: () => ({
        message: `Formato deve ser um de: ${LISTA_FORMATOS_EXPORTACAO.join(', ')}`,
      }),
    })
    .default(FORMATOS_EXPORTACAO.XLSX),
  // A lixeira não sai em planilha (M5).
  filtro: filtroLeadsSchema
    .refine((filtro) => filtro.situacao !== SITUACOES_LEAD.LIXEIRA, {
      message: 'A lixeira não pode ser exportada',
      path: ['situacao'],
    })
    .optional(),
});
