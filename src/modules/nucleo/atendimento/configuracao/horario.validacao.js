/**
 * @file Regras do horário semanal e dos feriados na gravação (S1-G05): 400 com o campo.
 */
import { erroDeValidacao } from '#core/errors/app-error.js';

import { ehDataValida } from '../conhecimento/feriados.js';
import { validarQuantidadeDeFeriados } from '../conhecimento/limites.validacao.js';
import {
  DIAS_NA_SEMANA,
  LIMITES_DO_HORARIO,
  MINUTOS_DA_HORA,
  MINUTOS_DO_DIA,
} from './constants.js';

const FIM_DO_DIA = '24:00';

/** @param {string} valor `HH:MM`, ou `24:00` no fim */
function emMinutos(valor, { permite24 }) {
  if (permite24 && valor === FIM_DO_DIA) {
    return MINUTOS_DO_DIA;
  }

  const partes = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(valor);

  return partes ? Number(partes[1]) * MINUTOS_DA_HORA + Number(partes[2]) : Number.NaN;
}

/**
 * Valida a semana e devolve os intervalos planos `{ dia, inicio, fim }` para gravar.
 * Regras: dia 0 a 6 sem repetir; `HH:MM`; `fim` igual a `inicio` é recusado (`fim` menor
 * cruza a meia-noite); até 6 intervalos por dia; sem sobreposição, nem entre a cauda de um
 * turno que cruza a meia-noite e o início do dia seguinte.
 *
 * @param {{ dia: number, intervalos: { inicio: string, fim: string }[] }[]} semana
 * @returns {{ dia: number, inicio: string, fim: string }[]}
 */
export function validarSemana(semana) {
  const vistos = new Set();
  /** @type {{ dia: number, inicio: string, fim: string }[]} */
  const planos = [];
  /** @type {{ dia: number, de: number, ate: number }[]} */
  const trechos = [];

  for (const { dia, intervalos } of semana) {
    if (!Number.isInteger(dia) || dia < 0 || dia >= DIAS_NA_SEMANA) {
      throw erroDeValidacao('dia', 'dia deve ser de 0 (domingo) a 6 (sábado).');
    }

    if (vistos.has(dia)) {
      throw erroDeValidacao('dia', 'Cada dia da semana pode aparecer uma vez.');
    }

    vistos.add(dia);

    if (intervalos.length > LIMITES_DO_HORARIO.INTERVALOS_POR_DIA) {
      throw erroDeValidacao(
        'intervalos',
        `Limite de ${LIMITES_DO_HORARIO.INTERVALOS_POR_DIA} intervalos por dia.`,
      );
    }

    for (const { inicio, fim } of intervalos) {
      const de = emMinutos(inicio, { permite24: false });
      const ate = emMinutos(fim, { permite24: true });

      if (Number.isNaN(de) || Number.isNaN(ate)) {
        throw erroDeValidacao(
          'intervalos',
          'Use o formato HH:MM (de 00:00 a 23:59; fim até 24:00).',
        );
      }

      if (de === ate) {
        throw erroDeValidacao('intervalos', 'O fim deve ser diferente do início.');
      }

      planos.push({ dia, inicio, fim });

      if (ate > de) {
        trechos.push({ dia, de, ate });
      } else {
        trechos.push({ dia, de, ate: MINUTOS_DO_DIA });

        // Fim `00:00` termina na meia-noite: a cauda no dia seguinte é vazia e não conta.
        if (ate > 0) {
          trechos.push({ dia: (dia + 1) % DIAS_NA_SEMANA, de: 0, ate });
        }
      }
    }
  }

  trechos.sort((a, b) => a.dia - b.dia || a.de - b.de);

  for (let i = 1; i < trechos.length; i += 1) {
    if (trechos[i].dia === trechos[i - 1].dia && trechos[i].de < trechos[i - 1].ate) {
      throw erroDeValidacao('intervalos', 'Os intervalos do mesmo dia não podem se sobrepor.');
    }
  }

  return planos.sort((a, b) => a.dia - b.dia || a.inicio.localeCompare(b.inicio));
}

/**
 * @param {{ data: string, nome: string, repetir: boolean }[]} feriados
 * @returns {{ data: string, nome: string, repetir: boolean }[]}
 */
export function validarFeriados(feriados) {
  validarQuantidadeDeFeriados(feriados.length);

  const datas = new Set();

  return feriados.map(({ data, nome, repetir }) => {
    if (!ehDataValida(data)) {
      throw erroDeValidacao('data', 'Use uma data real no formato AAAA-MM-DD.');
    }

    if (datas.has(data)) {
      throw erroDeValidacao('data', 'Há dois feriados na mesma data.');
    }

    datas.add(data);

    const limpo = nome.trim();

    if (limpo.length === 0 || limpo.length > LIMITES_DO_HORARIO.NOME_DO_FERIADO) {
      throw erroDeValidacao(
        'nome',
        `Informe o nome do feriado (até ${LIMITES_DO_HORARIO.NOME_DO_FERIADO} caracteres).`,
      );
    }

    return { data, nome: limpo, repetir };
  });
}
