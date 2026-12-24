/**
 * @file Schemas Zod da pontuação do lead pela conversa (S2-E06): a gravação pelo atendimento (API
 * pública, C3 v3) e as consultas das rotas de leitura.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import {
  LIMITES_DA_GRAVACAO_DA_PONTUACAO as GRAVACAO,
  MENSAGENS_DA_PONTUACAO_DA_CONVERSA as MENSAGENS,
  PONTUACAO_DA_CONVERSA,
} from '../constants.js';

const linhaDaExplicacao = z
  .object({
    sinal: z.string().trim().min(1).max(GRAVACAO.CHAVE_MAXIMA),
    rotulo: z.string().trim().min(1).max(PONTUACAO_DA_CONVERSA.ROTULO_MAXIMO),
    pontos: z.number().int().min(GRAVACAO.PONTOS_MINIMO).max(GRAVACAO.PONTOS_MAXIMO),
  })
  .strict();

/** O retrato dos sinais: só chaves fixas com booleano, número, texto curto ou objeto raso. */
const sinais = z
  .record(z.string().max(GRAVACAO.CHAVE_MAXIMA), z.unknown())
  .refine(
    (valor) => Object.keys(valor).length <= PONTUACAO_DA_CONVERSA.SINAIS_MAXIMO_CHAVES,
    'Retrato de sinais grande demais',
  )
  .refine(
    (valor) => JSON.stringify(valor).length <= GRAVACAO.TAMANHO_DOS_SINAIS,
    'Retrato de sinais grande demais',
  );

/** `gravarScoreDoLead(ator, pessoaId, entrada)`. */
export const gravarScoreSchema = z
  .object({
    score: z.number().int().min(0).max(GRAVACAO.NOTA_MAXIMA),
    sinais,
    explicacao: z.array(linhaDaExplicacao).max(PONTUACAO_DA_CONVERSA.EXPLICACAO_MAXIMO),
  })
  .strict();

/** `lerScoreDoLead(ator, { pessoaId | oportunidadeId })`: exatamente um. */
export const lerScoreSchema = z
  .object({
    pessoaId: z.string().uuid('Id de pessoa inválido').optional(),
    oportunidadeId: z.string().uuid('Id de negócio inválido').optional(),
  })
  .strict()
  .refine((valor) => Boolean(valor.pessoaId) !== Boolean(valor.oportunidadeId), {
    message: MENSAGENS.PEDIR_PESSOA_OU_OPORTUNIDADE,
  });

/** `lerScoresDosLeads(ator, pessoaIds)`. */
export const idsDasPessoasSchema = z
  .array(z.string().uuid(MENSAGENS.IDS_INVALIDOS))
  .max(PONTUACAO_DA_CONVERSA.CONSULTA_EM_LOTE, MENSAGENS.MUITOS_IDS);

/** `GET /crm/pontuacao-da-conversa?leadIds=a,b`. */
export const consultaEmLoteQuerySchema = z.object({
  leadIds: z
    .string({ required_error: MENSAGENS.IDS_INVALIDOS })
    .max(TEXT_LIMITS.TEXTO_LONGO, MENSAGENS.MUITOS_IDS)
    .transform((texto) =>
      texto
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    )
    .pipe(idsDasPessoasSchema),
});

/** `listarSinaisParaRecalculo(ator, pagina)`. */
export const paginaDoRecalculoSchema = z
  .object({
    depoisDe: z.string().uuid().nullable().optional(),
    limite: z.number().int().min(1).max(PONTUACAO_DA_CONVERSA.PAGINA_DO_RECALCULO).optional(),
  })
  .strict();
