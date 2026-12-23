/**
 * @file Valida a entrada das rotas das ferramentas do bot (S2-A01, C13): ids da conversa e da
 * chamada, o nome da ferramenta e a autonomia escolhida pelo dono; o modo observação e o
 * histórico (S2-A08). O teto de desconto (S2-A10) é validado pelo esquema da chave.
 */
import { z } from 'zod';

import {
  AUTONOMIAS,
  JANELA_DA_TAXA_DIAS,
  LIMITES_DA_REJEICAO,
  MOTIVOS_DA_REJEICAO,
  NOME_DA_FERRAMENTA,
} from '../constants.js';

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

/** `:conversaId`. */
export const conversaParamSchema = z
  .object({ conversaId: uuid('Id de conversa inválido') })
  .strict();

/** `:conversaId/ferramentas/:chamadaId`. */
export const chamadaParamSchema = z
  .object({
    conversaId: uuid('Id de conversa inválido'),
    chamadaId: uuid('Id de sugestão inválido'),
  })
  .strict();

/** `:nome` da ferramenta. */
export const ferramentaParamSchema = z
  .object({ nome: z.string().regex(NOME_DA_FERRAMENTA, 'Ferramenta inválida') })
  .strict();

/** Aprovar e rejeitar: sem corpo (ou `{}`). */
export const semCorpoSchema = z.object({}).strict().default({});

/** PUT da autonomia. */
export const autonomiaBodySchema = z
  .object({
    autonomia: z.enum(
      [AUTONOMIAS.DESLIGADO, AUTONOMIAS.BLOQUEADO, AUTONOMIAS.SOMBRA, AUTONOMIAS.AUTONOMO],
      {
        errorMap: () => ({
          message:
            'Escolha "Nunca faz", "Passa para a equipe", "Pede minha aprovação" ou "Faz sozinho"',
        }),
      },
    ),
  })
  .strict();

/** PUT do modo observação (S2-A08). */
export const observacaoBodySchema = z
  .object({
    ligado: z.boolean({
      required_error: 'Escolha ligar ou desligar o modo observação',
      invalid_type_error: 'Escolha ligar ou desligar o modo observação',
    }),
  })
  .strict();

const HISTORICO_PADRAO = 20;
const HISTORICO_MAXIMO = 100;

/** `GET .../ferramentas/historico?limite=`. */
export const historicoQuerySchema = z
  .object({
    limite: z.coerce
      .number({ invalid_type_error: 'Informe quantas mudanças quer ver' })
      .int('Informe quantas mudanças quer ver')
      .min(1, 'Informe quantas mudanças quer ver')
      .max(HISTORICO_MAXIMO, `Veja no máximo ${HISTORICO_MAXIMO} mudanças por vez`)
      .default(HISTORICO_PADRAO),
  })
  .strict();

/**
 * POST rejeitar (S2-A15): o motivo (lista fechada) e um texto livre curto, opcionais para quem
 * integra por API (a tela exige o motivo). O texto é dado: aparado, e o serviço sanea de novo
 * antes de gravar. Texto sem motivo da lista é recusado.
 */
export const rejeitarBodySchema = z
  .object({
    motivo: z
      .enum(Object.values(MOTIVOS_DA_REJEICAO), {
        errorMap: () => ({ message: 'Escolha um dos motivos da lista' }),
      })
      .optional(),
    texto: z
      .string({ invalid_type_error: 'Escreva o motivo em texto' })
      .trim()
      .max(LIMITES_DA_REJEICAO.TEXTO, `Escreva o motivo em até ${LIMITES_DA_REJEICAO.TEXTO} letras`)
      .optional(),
  })
  .strict()
  .refine((valor) => !valor.texto || valor.motivo, {
    message: 'Escolha um motivo da lista para acompanhar o texto',
    path: ['motivo'],
  })
  .default({});

/** `GET .../ferramentas/metricas?dias=`. */
export const metricasQuerySchema = z
  .object({
    dias: z.coerce
      .number({ invalid_type_error: 'Informe quantos dias quer ver' })
      .int('Informe quantos dias quer ver')
      .min(1, 'Informe quantos dias quer ver')
      .max(JANELA_DA_TAXA_DIAS.MAXIMA, `Veja no máximo ${JANELA_DA_TAXA_DIAS.MAXIMA} dias`)
      .default(JANELA_DA_TAXA_DIAS.PADRAO),
  })
  .strict();
