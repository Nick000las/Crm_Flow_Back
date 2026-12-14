/**
 * @file Nome IANA canônico de um fuso (`america/sao_paulo` → `America/Sao_Paulo`), ou `null` se
 * o `Intl` do Node não o reconhece. Valida pelo próprio runtime em vez de uma lista fixa, que
 * envelheceria com o tzdata.
 */
import { z } from 'zod';

import {
  BRAZIL_DOCUMENTS,
  BRAZIL_PHONE,
  FUSO_HORARIO_PADRAO,
  PAGINATION,
} from '#shared/constants/index.js';

const { CHAR_OFFSET, CHECK_DIGITS, MIN_REMAINDER, MODULO } = BRAZIL_DOCUMENTS;

/** Dígito verificador mod 11 a partir dos pesos. @param {number[]} valores @param {number[]} pesos */
function digitoVerificador(valores, pesos) {
  const resto = valores.reduce((soma, valor, i) => soma + valor * pesos[i], 0) % MODULO;

  return resto < MIN_REMAINDER ? 0 : MODULO - resto;
}

/** @param {string} texto */
function todosIguais(texto) {
  return [...texto].every((caractere) => caractere === texto[0]);
}

/**
 * CPF com dígitos verificadores corretos. Recebe só os 11 dígitos (sem
 * máscara); "111.111.111-11" e afins, que passam no cálculo, são recusados.
 *
 * @param {string} cpf
 */
export function cpfValido(cpf) {
  if (!new RegExp(`^\\d{${BRAZIL_DOCUMENTS.CPF_LENGTH}}$`).test(cpf) || todosIguais(cpf)) {
    return false;
  }

  const digitos = [...cpf].map(Number);
  const base = BRAZIL_DOCUMENTS.CPF_LENGTH - CHECK_DIGITS;

  for (let posicao = base; posicao < BRAZIL_DOCUMENTS.CPF_LENGTH; posicao += 1) {
    const pesos = Array.from({ length: posicao }, (_, i) => posicao + 1 - i);

    if (digitoVerificador(digitos.slice(0, posicao), pesos) !== digitos[posicao]) {
      return false;
    }
  }

  return true;
}

/** Pesos do CNPJ: da direita pra esquerda 2..9, repetindo. @param {number} tamanho */
function pesosCnpj(tamanho) {
  const ciclo = BRAZIL_DOCUMENTS.CNPJ_MAX_WEIGHT - BRAZIL_DOCUMENTS.CNPJ_MIN_WEIGHT + 1;

  return Array.from(
    { length: tamanho },
    (_, i) => BRAZIL_DOCUMENTS.CNPJ_MIN_WEIGHT + ((tamanho - 1 - i) % ciclo),
  );
}

/**
 * CNPJ numérico ou alfanumérico (12 posições [0-9A-Z] + 2 dígitos) com
 * dígitos verificadores corretos. Recebe a forma canônica: sem máscara,
 * maiúsculas.
 *
 * @param {string} cnpj
 */
export function cnpjValido(cnpj) {
  const base = BRAZIL_DOCUMENTS.CNPJ_LENGTH - CHECK_DIGITS;

  if (!new RegExp(`^[0-9A-Z]{${base}}\\d{${CHECK_DIGITS}}$`).test(cnpj) || todosIguais(cnpj)) {
    return false;
  }

  const valores = [...cnpj].map((caractere) => caractere.charCodeAt(0) - CHAR_OFFSET);

  for (let posicao = base; posicao < BRAZIL_DOCUMENTS.CNPJ_LENGTH; posicao += 1) {
    if (digitoVerificador(valores.slice(0, posicao), pesosCnpj(posicao)) !== valores[posicao]) {
      return false;
    }
  }

  return true;
}

const brazilPhonePattern = new RegExp(
  `^\\d{${BRAZIL_PHONE.LANDLINE_LENGTH},${BRAZIL_PHONE.MOBILE_LENGTH}}$`,
);

export const telefoneSchema = z
  .string()
  .regex(
    brazilPhonePattern,
    `Telefone deve ter ${BRAZIL_PHONE.LANDLINE_LENGTH} ou ${BRAZIL_PHONE.MOBILE_LENGTH} dígitos, sem formatação`,
  );

export const uuidSchema = z.string().uuid();

export const emailSchema = z.string().email();

export const paginacaoSchema = z.object({
  page: z.coerce.number().int().min(PAGINATION.MIN_PAGE).default(PAGINATION.DEFAULT_PAGE),
  perPage: z.coerce
    .number()
    .int()
    .min(PAGINATION.MIN_ITEMS_PER_PAGE)
    .max(PAGINATION.MAX_ITEMS_PER_PAGE)
    .default(PAGINATION.DEFAULT_ITEMS_PER_PAGE),
});

/**
 * Nome IANA canônico de um fuso (`america/sao_paulo` → `America/Sao_Paulo`),
 * ou `null` se o `Intl` do Node não o reconhece. Valida pelo próprio
 * runtime em vez de uma lista fixa, que envelheceria com o tzdata.
 *
 * @param {string} fuso
 * @returns {string | null}
 */
export function normalizarFusoHorario(fuso) {
  try {
    return new Intl.DateTimeFormat('pt-BR', { timeZone: fuso }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

const PADRAO_DIA_ISO = /^\d{4}-\d{2}-\d{2}$/;
const MS_POR_DIA_CIVIL = 86_400_000;

/**
 * O dia civil (`AAAA-MM-DD`) de um instante num fuso IANA: às 22h de São
 * Paulo o UTC já virou o dia, mas o dia do fuso não.
 *
 * @param {Date} instante
 * @param {string} fuso
 * @returns {string}
 */
export function diaCivilNoFuso(instante, fuso) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instante);
}

/**
 * Data (`AAAA-MM-DD`) e hora (0–23) locais de um instante num fuso. Fuso
 * inválido cai no padrão — o job não para por um tenant mal configurado.
 *
 * @param {Date} agora
 * @param {string} fuso
 * @returns {{ data: string, hora: number }}
 */
export function dataEHoraLocal(agora, fuso) {
  /** @param {string} timeZone */
  const formatoNo = (timeZone) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    });
  let formato;

  try {
    formato = formatoNo(fuso);
  } catch {
    formato = formatoNo(FUSO_HORARIO_PADRAO);
  }

  const partes = Object.fromEntries(
    formato.formatToParts(agora).map((parte) => [parte.type, parte.value]),
  );

  return { data: `${partes.year}-${partes.month}-${partes.day}`, hora: Number(partes.hour) };
}

/**
 * O último milissegundo do dia civil `AAAA-MM-DD` no fuso (o "até o fim do
 * dia" de um prazo, como o fim do trial). Acerta o horário de verão: confere
 * o deslocamento do fuso no próprio instante.
 *
 * @param {string} dia
 * @param {string} fuso
 * @returns {Date}
 */
export function fimDoDiaNoFuso(dia, fuso) {
  const meiaNoiteSeguinteUtc = new Date(`${dia}T00:00:00Z`).getTime() + MS_POR_DIA_CIVIL;
  /** Quanto o relógio do fuso está à frente do UTC naquele instante. @param {number} instante */
  const deslocamento = (instante) => {
    const partes = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: fuso,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
        .formatToParts(instante)
        .map((parte) => [parte.type, Number(parte.value)]),
    );

    return (
      Date.UTC(partes.year, partes.month - 1, partes.day, partes.hour, partes.minute, partes.second) -
      instante
    );
  };
  const aproximado = meiaNoiteSeguinteUtc - deslocamento(meiaNoiteSeguinteUtc);

  return new Date(meiaNoiteSeguinteUtc - deslocamento(aproximado) - 1);
}

/**
 * Dia de calendário `AAAA-MM-DD` que existe de fato (`2026-02-30` não passa):
 * o `Date` em UTC tem de devolver o mesmo texto.
 */
export const diaIsoSchema = z
  .string()
  .regex(PADRAO_DIA_ISO, 'Data inválida — use AAAA-MM-DD')
  .refine(
    (dia) => {
      const data = new Date(`${dia}T00:00:00Z`);

      return !Number.isNaN(data.getTime()) && data.toISOString().startsWith(dia);
    },
    { message: 'Data inexistente' },
  );

export const fusoHorarioSchema = z
  .string()
  .trim()
  .transform((fuso, ctx) => {
    const canonico = normalizarFusoHorario(fuso);

    if (!canonico) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Fuso horário inválido — use um nome IANA, ex: America/Sao_Paulo',
      });

      return z.NEVER;
    }

    return canonico;
  });
