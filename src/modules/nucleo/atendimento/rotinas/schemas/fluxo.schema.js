/**
 * @file Entrada das rotas do canvas, do rascunho e da publicação da rotina (S3-E04). O formato do
 * fluxo é do validador (`fluxo/validador.js`), que devolve os erros por bloco.
 */
import { z } from 'zod';

import { MODOS_DA_CONVERSAO } from '../fluxo/constants.js';
import { criarRotinaSchema } from './rotinas.schema.js';

const grafo = z.record(z.unknown(), {
  required_error: 'Envie o fluxo',
  invalid_type_error: 'Envie o fluxo',
});

const semRevisao = 'Recarregue o rascunho antes de salvar';

const revisao = z
  .number({ required_error: semRevisao, invalid_type_error: semRevisao })
  .int()
  .min(0, semRevisao);

/** A versão em vigor que a tela leu: ao criar o rascunho, impede partir de outra sem ver. */
const versaoLida = z.number().int().min(0).optional();

/** POST `/fluxo/previa`. */
export const previaDoFluxoSchema = z.object({ grafo }).strict();

/** POST `/:id/converter`. */
export const converterSchema = z
  .object({
    modo: z.enum([MODOS_DA_CONVERSAO.IA, MODOS_DA_CONVERSAO.SIMPLES], {
      errorMap: () => ({ message: 'Escolha a conversão com IA ou a simples' }),
    }),
  })
  .strict();

/** PUT `/:id/rascunho`: o fluxo ou o texto, nunca os dois. */
export const salvarRascunhoSchema = z
  .object({ grafo: grafo.optional(), conteudo: criarRotinaSchema.optional(), revisao, versaoLida })
  .strict()
  .refine((corpo) => (corpo.grafo === undefined) !== (corpo.conteudo === undefined), {
    path: ['grafo'],
    message: 'Envie o fluxo ou o texto da rotina, um dos dois',
  });

/** POST `/publicar`. */
export const publicarSchema = z
  .object({
    revisao,
    confirmarAvisos: z.boolean().default(false),
  })
  .strict();
