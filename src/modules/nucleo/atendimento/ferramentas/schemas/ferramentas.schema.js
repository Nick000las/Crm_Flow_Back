/**
 * @file Valida a entrada das rotas das ferramentas do bot (S2-A01, C13): ids da conversa e da
 * chamada, o nome da ferramenta e a autonomia escolhida pelo dono.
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
