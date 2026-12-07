/**
 * @file Regra da edição do horário de atendimento e dos feriados (S1-G05): valida, grava e
 * invalida o cache do contexto (C11) depois do commit.
 */
import {
  lerFusoDoTenant,
  lerHorarioGravado,
  substituirFeriados,
  substituirHorarioSemanal,
} from '#modules/nucleo/atendimento/conhecimento/adapters/horario.repository.js';
import { LIMITES_DO_CONTEXTO } from '#modules/nucleo/atendimento/conhecimento/constants.js';
import { invalidarContextoDoNegocio } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

import { LIMITES_DO_HORARIO } from '../constants.js';
import { validarFeriados, validarSemana } from '../horario.validacao.js';

/**
 * @param {string} tenantId
 * @returns {Promise<{
 *   fuso: string,
 *   semana: { dia: number, intervalos: { inicio: string, fim: string }[] }[],
 *   feriados: { id: string, data: string, nome: string, repetir: boolean }[],
 *   limites: { intervalosPorDia: number, feriados: number, nomeDoFeriado: number },
 * }>}
 */
export async function obterHorarioParaEdicao(tenantId) {
  const [gravado, fuso] = await Promise.all([
    lerHorarioGravado(tenantId),
    lerFusoDoTenant(tenantId),
  ]);
  const porDia = new Map();

  for (const { dia, inicio, fim } of gravado.intervalos) {
    porDia.set(dia, [...(porDia.get(dia) ?? []), { inicio, fim }]);
  }

  return {
    fuso: fuso ?? FUSO_HORARIO_PADRAO,
    semana: [...porDia.entries()].map(([dia, intervalos]) => ({ dia, intervalos })),
    feriados: gravado.feriados,
    limites: {
      intervalosPorDia: LIMITES_DO_HORARIO.INTERVALOS_POR_DIA,
      feriados: LIMITES_DO_CONTEXTO.FERIADOS_ITENS,
      nomeDoFeriado: LIMITES_DO_HORARIO.NOME_DO_FERIADO,
    },
  };
}

/**
 * Troca o horário semanal inteiro. Semana vazia apaga o horário (o bot volta a tratar como
 * "sempre há humano").
 *
 * @param {string} tenantId
 * @param {{ semana: { dia: number, intervalos: { inicio: string, fim: string }[] }[] }} dados
 */
export async function definirHorarioSemanal(tenantId, { semana }) {
  await substituirHorarioSemanal(tenantId, validarSemana(semana));
  await invalidarContextoDoNegocio(tenantId);

  return obterHorarioParaEdicao(tenantId);
}

/**
 * Troca a lista de feriados inteira.
 *
 * @param {string} tenantId
 * @param {{ feriados: { data: string, nome: string, repetir: boolean }[] }} dados
 */
export async function definirFeriados(tenantId, { feriados }) {
  await substituirFeriados(tenantId, validarFeriados(feriados));
  await invalidarContextoDoNegocio(tenantId);

  return obterHorarioParaEdicao(tenantId);
}
