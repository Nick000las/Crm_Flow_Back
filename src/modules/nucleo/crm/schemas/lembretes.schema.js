/**
 * @file Schemas Zod das rotas de lembretes de tarefas do CRM (M6.2).
 */
import { z } from 'zod';

import { LIMITES_DO_ASSISTENTE } from '#core/assistente/constants.js';
import { TEXT_LIMITS } from '#shared/constants/index.js';

import {
  ANTECEDENCIAS_LEMBRETE_MINUTOS,
  CANAIS_LEMBRETE,
  LEMBRETES,
  OPCOES_VALOR_DO_TEMPLATE_LEMBRETE,
} from '../constants.js';

const tipoAtividade = z
  .string({
    required_error: 'Informe o tipo de tarefa',
    invalid_type_error: 'Informe um tipo de tarefa válido',
  })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o tipo de tarefa');

const MENSAGEM_CANAL = 'Canal de lembrete inválido';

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

const ativo = z.boolean({ invalid_type_error: 'Informe sim ou não para ativo' });

/** O pedido em português, quando a configuração veio do assistente (M8.2). */
const textoOriginal = z
  .string({ invalid_type_error: 'Texto original inválido' })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Texto original inválido')
  .max(LIMITES_DO_ASSISTENTE.TEXTO, 'Texto original longo demais')
  .optional();

const templateId = z
  .string({
    required_error: 'Informe o template do WhatsApp',
    invalid_type_error: 'Template inválido',
  })
  .uuid('Template inválido');

/** Posição da variável do template (`"1"`, `"2"`…) → o que a regra coloca nela. */
const variaveisDoTemplate = z
  .record(
    z.string().regex(/^\d+$/, 'Posição de variável inválida'),
    z.enum(OPCOES_VALOR_DO_TEMPLATE_LEMBRETE, {
      invalid_type_error: 'Valor de variável inválido',
      message: 'A variável aceita apenas nome, data, hora ou empresa_tenant',
    }),
  )
  .superRefine((variaveis, contexto) => {
    const posicoes = Object.keys(variaveis).map(Number);

    if (new Set(posicoes).size !== posicoes.length) {
      contexto.addIssue({ code: 'custom', message: 'Posição de variável repetida' });
    }
  })
  // "07" e "7" são a mesma posição: o envio lê pela forma canônica.
  .transform((variaveis) =>
    Object.fromEntries(Object.entries(variaveis).map(([posicao, valor]) => [Number(posicao), valor])),
  );

export const criarRegraLembreteBodySchema = z.discriminatedUnion(
  'canal',
  [
    z.object({
      canal: z.literal(CANAIS_LEMBRETE.EMAIL),
      tipoAtividade,
      antecedenciaMinutos,
      assunto,
      texto,
      ativo: ativo.default(true),
      textoOriginal,
    }),
    z.object({
      canal: z.literal(CANAIS_LEMBRETE.WHATSAPP),
      tipoAtividade,
      antecedenciaMinutos,
      templateId,
      variaveis: variaveisDoTemplate.default({}),
      ativo: ativo.default(true),
      textoOriginal,
    }),
  ],
  { errorMap: () => ({ message: MENSAGEM_CANAL }) },
);

export const editarRegraLembreteBodySchema = z
  .object({
    tipoAtividade: tipoAtividade.optional(),
    antecedenciaMinutos: antecedenciaMinutos.optional(),
    assunto: assunto.optional(),
    texto: texto.optional(),
    templateId: templateId.optional(),
    variaveis: variaveisDoTemplate.optional(),
    ativo: ativo.optional(),
    textoOriginal,
  })
  .refine((dados) => Object.keys(dados).some((campo) => campo !== 'textoOriginal'), {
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
