/**
 * @file Peças de validação compartilhadas pelos schemas da agenda: id, texto, horário do dia e
 * paginação.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import { LIMITES_AGENDA, TEMPO } from '../constants.js';

export const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

export const nomeSchema = z
  .string({ required_error: 'Informe o nome', invalid_type_error: 'Informe um nome válido' })
  .trim()
  .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o nome')
  .max(LIMITES_AGENDA.NOME_MAXIMO, `Use até ${LIMITES_AGENDA.NOME_MAXIMO} caracteres`);

/** Texto vazio vira "sem descrição". */
export const descricaoSchema = z
  .string({ invalid_type_error: 'Informe uma descrição válida' })
  .trim()
  .max(LIMITES_AGENDA.DESCRICAO_MAXIMA, `Use até ${LIMITES_AGENDA.DESCRICAO_MAXIMA} caracteres`)
  .transform((texto) => texto || null)
  .nullable();

/** Texto livre opcional com limite; vazio vira `null`. */
export const textoOpcionalSchema = (maximo, mensagem) =>
  z
    .string({ invalid_type_error: mensagem })
    .trim()
    .max(maximo, `Use até ${maximo} caracteres`)
    .transform((texto) => texto || null)
    .nullable();

const ESPACO_OU_CONTROLE = /[\s\p{Cc}]/u;

/** O endereço só se for https, com domínio e sem usuário e senha; senão `null`. */
function comoLinkSeguro(texto) {
  if (ESPACO_OU_CONTROLE.test(texto) || !URL.canParse(texto)) {
    return null;
  }

  const url = new URL(texto);
  const seguro =
    url.protocol === 'https:' && url.hostname.includes('.') && !url.username && !url.password;

  return seguro ? url.href : null;
}

const MENSAGEM_DO_LINK = `Informe um link que comece com https:// e tenha até ${LIMITES_AGENDA.LINK_DO_MAPA_MAXIMO} caracteres`;

/** Link do mapa: só `https://` (nunca `javascript:`, `data:` ou `http:`); vazio vira `null`. */
export const linkDoMapaSchema = z
  .string({ invalid_type_error: MENSAGEM_DO_LINK })
  .trim()
  .max(TEXT_LIMITS.URL, MENSAGEM_DO_LINK)
  .transform((texto, ctx) => {
    if (!texto) {
      return null;
    }

    const link = comoLinkSeguro(texto);

    if (!link || link.length > LIMITES_AGENDA.LINK_DO_MAPA_MAXIMO) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: MENSAGEM_DO_LINK });

      return z.NEVER;
    }

    return link;
  })
  .nullable();

export const ativoSchema = z.boolean({ invalid_type_error: 'Informe se está ativo' });

/** `true`/`false` na query string. */
export const booleanoDaQuery = z
  .enum(['true', 'false'], { errorMap: () => ({ message: 'Use true ou false' }) })
  .optional()
  .transform((valor) => (valor === undefined ? undefined : valor === 'true'));

/** Instante ISO 8601 com fuso (`2026-03-08T12:00:00Z` ou `-03:00`), entregue como `Date`. */
export const instanteSchema = (mensagem) =>
  z
    .string({ required_error: mensagem, invalid_type_error: mensagem })
    .datetime({ offset: true, message: mensagem })
    .transform((texto) => new Date(texto));

const HORA_DO_DIA = /^(\d{2}):(\d{2})$/;

/**
 * "HH:MM" em minutos desde a meia-noite. "24:00" é o fim do dia e só vale como fim.
 *
 * @param {string} mensagem
 */
export const horaDoDiaSchema = (mensagem) =>
  z
    .string({ required_error: mensagem, invalid_type_error: mensagem })
    .trim()
    .regex(HORA_DO_DIA, mensagem)
    .transform((texto, ctx) => {
      const [, horas, minutos] = HORA_DO_DIA.exec(texto);
      const total = Number(horas) * TEMPO.MINUTOS_POR_HORA + Number(minutos);

      if (Number(minutos) >= TEMPO.MINUTOS_POR_HORA || total > TEMPO.MINUTOS_POR_DIA) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: mensagem });

        return z.NEVER;
      }

      return total;
    });

/** `pagina` e `porPagina` da query de listas paginadas. */
export const paginacaoSchema = {
  pagina: z.coerce
    .number({ invalid_type_error: 'Informe uma página válida' })
    .int('Informe uma página inteira')
    .min(1, 'A primeira página é a 1')
    .default(1),
  porPagina: z.coerce
    .number({ invalid_type_error: 'Informe um tamanho de página válido' })
    .int('Informe um tamanho de página inteiro')
    .min(1, 'O mínimo é 1 por página')
    .max(LIMITES_AGENDA.POR_PAGINA_MAXIMO, `O máximo é ${LIMITES_AGENDA.POR_PAGINA_MAXIMO}`)
    .default(LIMITES_AGENDA.POR_PAGINA_PADRAO),
};

export const buscaSchema = z
  .string()
  .trim()
  .max(LIMITES_AGENDA.BUSCA_MAXIMA, 'Busca muito longa')
  .optional()
  .transform((texto) => texto || undefined);

/** Corpo de PATCH: só o que veio muda; vazio é erro. */
export const algumCampo = (corpo) => Object.keys(corpo).length > 0;
export const MENSAGEM_ALGUM_CAMPO = { message: 'Informe ao menos um campo para alterar' };
