/** @file Valida a entrada das rotas das respostas rápidas (S2-G03): atalho, título, texto e ids. */
import { z } from 'zod';

import { LIMITES_DAS_RESPOSTAS_RAPIDAS as LIMITES } from '../constants.js';
import { problemaNasVariaveis } from '../variaveis.js';

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

/** Atalho sem a barra: minúsculas, números, `_` e `-` (a barra é só do compositor). */
const atalho = z
  .string({ required_error: 'Informe o atalho', invalid_type_error: 'Atalho inválido' })
  .trim()
  .toLowerCase()
  .transform((valor) => valor.replace(/^\/+/, ''))
  .pipe(
    z
      .string()
      .regex(
        new RegExp(`^[a-z0-9_-]{1,${LIMITES.ATALHO_MAXIMO}}$`),
        `O atalho tem de 1 a ${LIMITES.ATALHO_MAXIMO} letras minúsculas, números, _ ou -`,
      ),
  );

const titulo = z
  .string({ required_error: 'Informe o título', invalid_type_error: 'Título inválido' })
  .trim()
  .min(1, 'Informe o título')
  .max(LIMITES.TITULO_MAXIMO, `O título tem até ${LIMITES.TITULO_MAXIMO} caracteres`);

const texto = z
  .string({ required_error: 'Informe o texto', invalid_type_error: 'Texto inválido' })
  .trim()
  .min(1, 'Informe o texto')
  .max(LIMITES.TEXTO_MAXIMO, `O texto tem até ${LIMITES.TEXTO_MAXIMO} caracteres`)
  .superRefine((valor, ctx) => {
    const problema = problemaNasVariaveis(valor);

    if (problema) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: problema });
    }
  });

/** `:respostaId`. */
export const respostaParamSchema = z
  .object({ respostaId: uuid('Id de resposta rápida inválido') })
  .strict();

/** Corpo de `POST /atendimento/respostas-rapidas`. */
export const criarRespostaBodySchema = z.object({ atalho, titulo, texto }).strict();

/** Corpo de `PATCH /atendimento/respostas-rapidas/:respostaId`: ao menos um campo. */
export const editarRespostaBodySchema = z
  .object({
    atalho: atalho.optional(),
    titulo: titulo.optional(),
    texto: texto.optional(),
    ativa: z.boolean().optional(),
  })
  .strict()
  .refine((corpo) => Object.keys(corpo).length > 0, { message: 'Informe o que mudar' });

/** `?incluirDesativadas=true` (a gestão vê as desativadas; o compositor, só as ativas). */
export const listarRespostasQuerySchema = z
  .object({
    incluirDesativadas: z
      .enum(['true', 'false'])
      .optional()
      .transform((valor) => valor === 'true'),
  })
  .strict();
