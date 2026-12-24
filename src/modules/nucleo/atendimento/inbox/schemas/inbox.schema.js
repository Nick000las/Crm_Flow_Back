/**
 * @file Valida a query das leituras do inbox (S1-E01 e INB-03): escopo, recorte do bot, status,
 * limite e cursor da lista de conversas, e limite e cursor das mensagens. O cursor é conferido no
 * service (`cursor.js`).
 */
import { z } from 'zod';

import { STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';
import { filtroDeEtiquetasSchema } from '#modules/nucleo/atendimento/etiquetas/schemas/etiquetas.schema.js';
import { TEXT_LIMITS } from '#shared/constants/index.js';

import {
  BUSCA_DO_INBOX,
  ESCOPOS_DA_LISTA,
  PAGINACAO_DO_INBOX,
  RECORTES_DA_LISTA,
} from '../constants.js';
import { SITUACOES_DO_FILTRO } from '../situacao.constants.js';

const STATUS_ACEITOS = Object.values(STATUS_DA_CONVERSA);

/** @param {number} padrao @param {number} maximo */
const limite = (padrao, maximo) =>
  z.coerce
    .number({ invalid_type_error: 'Informe o limite como número' })
    .int('Informe o limite como número inteiro')
    .min(1, 'O limite mínimo é 1')
    .max(maximo, `O limite máximo é ${maximo}`)
    .default(padrao);

const cursor = z
  .string()
  .trim()
  .min(1, 'Cursor inválido')
  .max(TEXT_LIMITS.CURSOR, 'Cursor inválido')
  .optional();

/**
 * `?escopo=minhas|sem_dono|todas&status=aberta,pausada&etiquetas=id,id&etiquetasModo=e|ou&limite=20
 * &cursor=...`. `status` aceita um ou mais valores separados por vírgula; sem ele, todos.
 * `busca` (S2-G04) filtra por texto de mensagem, nome/telefone do contato e pessoa do CRM.
 * `etiquetas` (INB-20) filtra pelas etiquetas de conversa: `etiquetasModo=e` exige todas, `ou` (padrão), ao menos uma.
 */
export const listarConversasQuerySchema = z
  .object({
    escopo: z
      .enum(/** @type {[string, ...string[]]} */ (Object.values(ESCOPOS_DA_LISTA)), {
        errorMap: () => ({ message: 'Escopo inválido' }),
      })
      .default(ESCOPOS_DA_LISTA.TODAS),
    recorte: z
      .enum(/** @type {[string, ...string[]]} */ (Object.values(RECORTES_DA_LISTA)), {
        errorMap: () => ({ message: 'Recorte inválido' }),
      })
      .optional(),
    status: z
      .string()
      .max(TEXT_LIMITS.TEXTO_CURTO, 'Status inválido')
      .optional()
      .transform((texto) => {
        const lista = texto
          ?.split(',')
          .map((valor) => valor.trim())
          .filter(Boolean);

        return lista?.length ? [...new Set(lista)] : undefined;
      })
      .refine((lista) => !lista || lista.every((valor) => STATUS_ACEITOS.includes(valor)), {
        message: 'Status inválido',
      }),
    // S2-G05: aberta, pendente, adiada ou resolvida (`?situacao=`); soma-se aos outros filtros.
    situacao: z
      .enum(/** @type {[string, ...string[]]} */ (Object.values(SITUACOES_DO_FILTRO)), {
        errorMap: () => ({ message: 'Situação inválida' }),
      })
      .optional(),
    ...filtroDeEtiquetasSchema,
    // S3-C01: `?fila=<id>` mostra só as conversas da fila (soma-se aos outros filtros).
    fila: z.string().uuid('Fila inválida').optional(),
    busca: z
      .string({ invalid_type_error: 'Informe a busca como texto' })
      .trim()
      .min(BUSCA_DO_INBOX.MINIMO, `Informe ao menos ${BUSCA_DO_INBOX.MINIMO} caracteres na busca`)
      .max(BUSCA_DO_INBOX.MAXIMO, `A busca aceita até ${BUSCA_DO_INBOX.MAXIMO} caracteres`)
      .optional(),
    limite: limite(PAGINACAO_DO_INBOX.CONVERSAS_PADRAO, PAGINACAO_DO_INBOX.CONVERSAS_MAXIMO),
    cursor,
  })
  .strict();

/** `?limite=30&cursor=...`: as mensagens da mais nova para a mais antiga. */
export const listarMensagensQuerySchema = z
  .object({
    limite: limite(PAGINACAO_DO_INBOX.MENSAGENS_PADRAO, PAGINACAO_DO_INBOX.MENSAGENS_MAXIMO),
    cursor,
  })
  .strict();
