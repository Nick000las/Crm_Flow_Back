/**
 * @file Valida o link público de autoagendamento (S3-B01): a tela do dono (ligar, desligar,
 * revogar) e as rotas sem login (consulta de horários, reserva e, do S3-B02, a entrada na lista
 * de espera). Tudo estrito: chave a mais é 400, nunca ignorada.
 */
import { z } from 'zod';

import { ESCOPOS_DO_LINK, LIMITES_DO_LINK as L } from '../constants/link-de-agendamento.js';
import { PERIODOS_DA_ESPERA } from '../constants/lista-de-espera.js';
import { instanteSchema, uuid } from './comum.schema.js';

export const linkIdParamSchema = z.object({ id: uuid('Id de link inválido') });

export const ligarLinkBodySchema = z
  .object({
    escopo: z.enum(/** @type {[string, ...string[]]} */ (Object.values(ESCOPOS_DO_LINK)), {
      errorMap: () => ({ message: 'Use empresa, unidade ou profissional' }),
    }),
    recursoId: uuid('Escolha a unidade ou o profissional').nullish(),
  })
  .strict();

const DATA = /^\d{4}-\d{2}-\d{2}$/u;

/** `AAAA-MM-DD` que existe no calendário (`2026-02-30` não passa). */
const dataSchema = z
  .string({ required_error: 'Informe o dia', invalid_type_error: 'Informe o dia' })
  .regex(DATA, 'Informe o dia como AAAA-MM-DD')
  .refine((texto) => {
    const data = new Date(`${texto}T00:00:00Z`);

    return !Number.isNaN(data.getTime()) && data.toISOString().startsWith(texto);
  }, 'Informe um dia válido');

export const horariosPublicosQuerySchema = z
  .object({
    servicoId: uuid('Escolha o serviço'),
    de: dataSchema,
    dias: z.coerce
      .number({ invalid_type_error: 'Informe os dias como número' })
      .int('Informe dias inteiros')
      .min(1, 'O mínimo é 1 dia')
      .max(L.DIAS_POR_CONSULTA, `O máximo é ${L.DIAS_POR_CONSULTA} dias`)
      .default(L.DIAS_POR_CONSULTA),
  })
  .strict();

/** Sem caractere de controle e sem `<` ou `>`: o nome vai para o CRM e para mensagens. */
const SEM_CONTROLE = /^[^\p{Cc}\p{Cf}<>]*$/u;
const TELEFONE = /^\+?[\d\s().-]+$/u;

/** Nome, WhatsApp, aceite, chave e campo-isca: os mesmos na reserva e na lista de espera. */
const dadosDoVisitante = {
  nome: z
    .string({ required_error: 'Informe seu nome', invalid_type_error: 'Informe seu nome' })
    .trim()
    .min(L.NOME_MINIMO, 'Informe seu nome')
    .max(L.NOME_MAXIMO, `Use até ${L.NOME_MAXIMO} caracteres`)
    .regex(SEM_CONTROLE, 'Use só letras, números e pontuação comum'),
  telefone: z
    .string({
      required_error: 'Informe seu telefone',
      invalid_type_error: 'Informe seu telefone',
    })
    .trim()
    .min(1, 'Informe seu telefone')
    .max(L.TELEFONE_MAXIMO, 'Telefone longo demais')
    .regex(TELEFONE, 'Informe um telefone com DDD'),
  chave: uuid('Pedido inválido'),
  // O campo-isca: a página o esconde de gente; robô que preenche não reserva nem entra na lista.
  site: z.string().max(L.ISCA_MAXIMA).optional(),
};

export const reservarPublicoBodySchema = z
  .object({
    servicoId: uuid('Escolha o serviço'),
    recursoId: uuid('Escolha o horário'),
    inicio: instanteSchema('Escolha o horário'),
    ...dadosDoVisitante,
    aceite: z.literal(true, {
      errorMap: () => ({ message: 'Para agendar, aceite o aviso de privacidade' }),
    }),
  })
  .strict();

/**
 * Entrar na lista de espera pela página (S3-B02): o serviço, o profissional (opcional; no link
 * de um profissional é sempre ele), os dias e a parte do dia. A unidade vem do escopo do link.
 */
export const entrarNaEsperaPublicaBodySchema = z
  .object({
    servicoId: uuid('Escolha o serviço'),
    recursoId: uuid('Escolha o profissional').nullish(),
    dataDe: dataSchema,
    dataAte: dataSchema,
    periodo: z.enum(/** @type {[string, ...string[]]} */ (Object.values(PERIODOS_DA_ESPERA)), {
      errorMap: () => ({ message: 'Escolha manhã, tarde, noite ou qualquer horário' }),
    }),
    ...dadosDoVisitante,
    aceite: z.literal(true, {
      errorMap: () => ({ message: 'Para entrar na lista, aceite o aviso de privacidade' }),
    }),
  })
  .strict();
