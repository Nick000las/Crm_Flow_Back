/**
 * @file Schemas Zod da configuração dos lembretes da agenda (S2-B06 e S2-B07) e das consultas.
 * Mensagens em português, para a tela mostrar.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import {
  ANTECEDENCIAS_DO_LEMBRETE,
  LIMITES_DOS_LEMBRETES as L,
  TIPOS_DE_LEMBRETE,
  VARIAVEIS_POR_TIPO,
} from '../constants.js';

const TAMANHO_MAXIMO_DO_NOME = 512;

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

const horas = z
  .number({ invalid_type_error: 'Informe as horas antes da consulta' })
  .int('Use um número inteiro de horas')
  .min(L.HORAS_MINIMAS_DA_ANAMNESE, `O mínimo é ${L.HORAS_MINIMAS_DA_ANAMNESE} hora`)
  .max(L.HORAS_MAXIMAS_DA_ANAMNESE, `O máximo é ${L.HORAS_MAXIMAS_DA_ANAMNESE} horas (30 dias)`);

/** Nome do template como a Meta exige: minúsculas, números e `_`. */
const nomeDoTemplate = z
  .string({ required_error: 'Informe o nome do template' })
  .trim()
  .min(1, 'Informe o nome do template')
  .max(TAMANHO_MAXIMO_DO_NOME, 'O nome do template é longo demais')
  .regex(/^[a-z0-9_]+$/u, 'Use só letras minúsculas, números e _ no nome do template');

const idiomaDoTemplate = z
  .string({ required_error: 'Informe o idioma do template' })
  .trim()
  .regex(/^[a-z]{2}(_[A-Z]{2})?$/u, 'Use o código do idioma, como pt_BR');

/**
 * Template de um tipo: nome e idioma aprovados na Meta e as variáveis NA ORDEM de {{1}}, {{2}}...
 *
 * @param {keyof typeof VARIAVEIS_POR_TIPO} tipo
 */
const templateDoTipo = (tipo) =>
  z
    .object({
      nome: nomeDoTemplate,
      idioma: idiomaDoTemplate.default('pt_BR'),
      variaveis: z
        .array(z.enum(/** @type {[string, ...string[]]} */ ([...VARIAVEIS_POR_TIPO[tipo]])), {
          invalid_type_error: 'Informe as variáveis do template',
        })
        .max(L.VARIAVEIS_POR_TEMPLATE, `No máximo ${L.VARIAVEIS_POR_TEMPLATE} variáveis`),
      comBotoes: z.boolean().default(tipo === TIPOS_DE_LEMBRETE.LEMBRETE),
    })
    .strict()
    .nullable();

const anamnese = z
  .object({
    formularioId: uuid('Escolha o formulário'),
    antecedenciaHoras: horas,
  })
  .strict();

const anamnesePorServico = anamnese
  .extend({ servicoId: uuid('Escolha o serviço'), ativo: z.boolean().default(true) })
  .strict();

export const configuracaoBodySchema = z
  .object({
    lembrete: z.enum(Object.values(ANTECEDENCIAS_DO_LEMBRETE), {
      errorMap: () => ({ message: 'Escolha 24 horas antes, 2 horas antes, as duas ou desligado' }),
    }),
    confirmacaoAtiva: z.boolean({ required_error: 'Informe se a confirmação fica ligada' }),
    templates: z
      .object({
        confirmacao: templateDoTipo(TIPOS_DE_LEMBRETE.CONFIRMACAO).default(null),
        lembrete: templateDoTipo(TIPOS_DE_LEMBRETE.LEMBRETE).default(null),
        anamnese: templateDoTipo(TIPOS_DE_LEMBRETE.ANAMNESE).default(null),
      })
      .strict()
      .default({}),
    anamnese: z
      .object({
        padrao: anamnese.nullable().default(null),
        servicos: z
          .array(anamnesePorServico)
          .max(L.SERVICOS_COM_ANAMNESE, `No máximo ${L.SERVICOS_COM_ANAMNESE} serviços`)
          .default([]),
      })
      .strict()
      .default({}),
  })
  .strict()
  .superRefine((corpo, contexto) => {
    const ids = corpo.anamnese.servicos.map((item) => item.servicoId);

    if (corpo.templates.anamnese && !corpo.templates.anamnese.variaveis.includes('link')) {
      contexto.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['templates', 'anamnese', 'variaveis'],
        message:
          'O template da anamnese precisa da variável "link" para levar o link do formulário',
      });
    }

    if (new Set(ids).size !== ids.length) {
      contexto.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['anamnese', 'servicos'],
        message: 'Cada serviço aparece uma vez só',
      });
    }
  });

/** `GET /atendimento/lembretes/reservas?ids=a,b`: até 50 ids. */
export const consultaPorReservasSchema = z
  .object({
    ids: z
      .string({ required_error: 'Informe as reservas' })
      .max(TEXT_LIMITS.TEXTO_EXTENSO, 'Há reservas demais na consulta')
      .transform((texto) =>
        texto
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      )
      .pipe(
        z
          .array(z.string().uuid('Reserva inválida'))
          .min(1, 'Informe ao menos uma reserva')
          .max(L.RESERVAS_POR_CONSULTA, `No máximo ${L.RESERVAS_POR_CONSULTA} reservas`),
      ),
  })
  .strict();
