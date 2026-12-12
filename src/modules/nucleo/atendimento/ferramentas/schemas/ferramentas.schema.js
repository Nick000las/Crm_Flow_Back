/**
 * @file Valida a entrada das rotas das ferramentas do bot (S2-A01, C13): ids da conversa e da
 * chamada, o nome da ferramenta e a autonomia escolhida pelo dono; o modo observação e o
 * histórico (S2-A08). O teto de desconto (S2-A10) é validado pelo esquema da chave.
 */
import { z } from 'zod';

import { AUTONOMIAS, NOME_DA_FERRAMENTA } from '../constants.js';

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
    autonomia: z.enum([AUTONOMIAS.DESLIGADO, AUTONOMIAS.SOMBRA, AUTONOMIAS.AUTONOMO], {
      errorMap: () => ({ message: 'Escolha "Nunca faz", "Pede minha aprovação" ou "Faz sozinho"' }),
    }),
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
