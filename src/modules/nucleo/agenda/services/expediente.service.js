/**
 * @file SERVICE: expediente semanal de um recurso, em horário local da empresa. Confere que os
 * intervalos de um mesmo dia não se sobrepõem e devolve "HH:MM" para a tela.
 */
import {
  listarExpediente,
  substituirExpediente,
} from '../adapters/agenda-expediente.repository.js';
import { buscarRecurso } from '../adapters/agenda-recursos.repository.js';
import { TEMPO } from '../constants.js';
import { erroExpedienteSobreposto, erroRecursoNaoEncontrado } from './erros.js';

/** Minutos desde a meia-noite em "HH:MM" (1440 vira "24:00"). */
export function minutosParaHora(minutos) {
  const dois = (numero) => String(numero).padStart(TEMPO.CASAS_DATA, '0');

  return `${dois(Math.floor(minutos / TEMPO.MINUTOS_POR_HORA))}:${dois(minutos % TEMPO.MINUTOS_POR_HORA)}`;
}

/** Há dois intervalos do mesmo dia que se encostam por dentro? (Encostar nas pontas é válido.) */
function temSobreposicao(intervalos) {
  const ordenados = [...intervalos].sort(
    (a, b) => a.diaSemana - b.diaSemana || a.inicio - b.inicio,
  );

  return ordenados.some(
    (item, indice) =>
      indice > 0 &&
      ordenados[indice - 1].diaSemana === item.diaSemana &&
      item.inicio < ordenados[indice - 1].fim,
  );
}

async function garantirRecurso(tenantId, recursoId) {
  if (!(await buscarRecurso(tenantId, recursoId))) {
    throw erroRecursoNaoEncontrado();
  }
}

/**
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<{ intervalos: { diaSemana: number, inicio: string, fim: string }[] }>}
 */
export async function obterExpediente(tenantId, recursoId) {
  await garantirRecurso(tenantId, recursoId);

  const linhas = await listarExpediente(tenantId, recursoId);

  return {
    intervalos: linhas.map((linha) => ({
      diaSemana: linha.dia_semana,
      inicio: minutosParaHora(linha.inicio_minutos),
      fim: minutosParaHora(linha.fim_minutos),
    })),
  };
}

/**
 * Troca o expediente inteiro do recurso.
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @param {{ diaSemana: number, inicio: number, fim: number }[]} intervalos  minutos do dia
 */
export async function definirExpediente(tenantId, recursoId, intervalos) {
  await garantirRecurso(tenantId, recursoId);

  if (temSobreposicao(intervalos)) {
    throw erroExpedienteSobreposto();
  }

  await substituirExpediente(tenantId, recursoId, intervalos);

  return obterExpediente(tenantId, recursoId);
}
