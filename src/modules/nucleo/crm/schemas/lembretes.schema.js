/**
 * @file Schemas Zod das rotas de lembretes de tarefas do CRM (M6.2).
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import { ANTECEDENCIAS_LEMBRETE_MINUTOS, CANAIS_LEMBRETE, LEMBRETES } from '../constants.js';

const tipoAtividade = z
  .string({
    required_error: 'Informe o tipo de tarefa',
    invalid_type_error: 'Informe um tipo de tarefa válido',
  })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o tipo de tarefa');

const canal = z.enum([CANAIS_LEMBRETE.EMAIL], {
  required_error: 'Informe o canal do lembrete',
  invalid_type_error: 'Canal de lembrete inválido',
});

const antecedenciaMinutos = z
  .number({
    required_error: 'Informe a antecedência do lembrete',
    invalid_type_error: 'Antecedência inválida',
  })
  .int('Antecedência inválida')
  .refine((valor) => ANTECEDENCIAS_LEMBRETE_MINUTOS.includes(valor), {
    message: 'Antecedência deve ser 15 min, 1 h, 2 h, 1 dia ou 2 dias',
  });

const assunto = z
  .string({
    required_error: 'Informe o assunto do e-mail',
    invalid_type_error: 'Informe um assunto válido',
  })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o assunto do e-mail')
  .max(LEMBRETES.ASSUNTO_MAX, `O assunto pode ter no máximo ${LEMBRETES.ASSUNTO_MAX} caracteres`)
  .refine((valor) => !/[\r\n]/.test(valor), {
    message: 'O assunto não pode conter quebras de linha',
  });

const texto = z
  .string({
    required_error: 'Informe o texto do e-mail',
    invalid_type_error: 'Informe um texto válido',
  })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o texto do e-mail')
  .max(LEMBRETES.TEXTO_MAX, `O texto pode ter no máximo ${LEMBRETES.TEXTO_MAX} caracteres`);

export const salvarConfigLembretesBodySchema = z.object({
  emailResposta: z
    .string({ invalid_type_error: 'Informe um e-mail válido' })
    .trim()
    .email('Informe um e-mail para respostas válido')
    .max(LEMBRETES.EMAIL_MAX, `O e-mail pode ter no máximo ${LEMBRETES.EMAIL_MAX} caracteres`)
    .transform((valor) => valor.toLowerCase())
    .nullable(),
});

export const criarRegraLembreteBodySchema = z.object({
  tipoAtividade,
  canal,
  antecedenciaMinutos,
  assunto,
  texto,
  ativo: z.boolean({ invalid_type_error: 'Informe sim ou não para ativo' }).default(true),
});

export const editarRegraLembreteBodySchema = z
  .object({
    tipoAtividade: tipoAtividade.optional(),
    antecedenciaMinutos: antecedenciaMinutos.optional(),
    assunto: assunto.optional(),
    texto: texto.optional(),
    ativo: z.boolean({ invalid_type_error: 'Informe sim ou não para ativo' }).optional(),
  })
  .refine((dados) => Object.keys(dados).length > 0, {
    message: 'Informe ao menos um campo para atualizar',
  });

export const regraLembreteIdParamSchema = z.object({
  id: z.string().uuid('Regra de lembrete inválida'),
});

export const descadastroLembreteBodySchema = z.object({
  token: z
    .string({
      required_error: 'Informe o token de descadastro',
      invalid_type_error: 'Token inválido',
    })
    .trim()
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o token de descadastro')
    .max(LEMBRETES.TOKEN_MAX, 'Token inválido'),
});
