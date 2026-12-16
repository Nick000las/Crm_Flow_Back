/**
 * @file Regras puras dos números do atendimento (S2-H01 e S2-H02): período, série contínua por dia
 * e por hora, taxas e tempos. Sem banco: o repositório entrega contagens e este arquivo monta a
 * resposta.
 */
import {
  CASAS_DA_TAXA,
  CASAS_DO_TEMPO,
  HORAS_DO_DIA,
  LIMITES_DAS_METRICAS,
  MS_POR_DIA,
  TAMANHO_DO_DIA,
} from './constants.js';

/** @param {string} dia `AAAA-MM-DD` @returns {number} meia-noite UTC do dia, em ms; NaN se inválido */
function instanteDoDia(dia) {
  const [ano, mes, diaDoMes] = dia.split('-').map(Number);
  const data = new Date(Date.UTC(ano, mes - 1, diaDoMes));
  const confere =
    data.getUTCFullYear() === ano &&
    data.getUTCMonth() === mes - 1 &&
    data.getUTCDate() === diaDoMes;

  return confere ? data.getTime() : Number.NaN;
}

/** @param {number} ms @returns {string} */
const diaDoInstante = (ms) => new Date(ms).toISOString().slice(0, TAMANHO_DO_DIA);

/** `AAAA-MM-DD` é um dia que existe no calendário. @param {string} dia */
export function diaValido(dia) {
  return Number.isFinite(instanteDoDia(dia));
}

/**
 * Quantos dias há entre as duas pontas, contando as duas.
 *
 * @param {string} de
 * @param {string} ate
 */
export function diasDoPeriodo(de, ate) {
  return Math.round((instanteDoDia(ate) - instanteDoDia(de)) / MS_POR_DIA) + 1;
}

/**
 * O período padrão: os últimos N dias terminando em `hoje` (o dia de hoje no fuso da empresa).
 *
 * @param {string} hoje
 * @param {number} [dias]
 * @returns {{ de: string, ate: string }}
 */
export function periodoPadrao(hoje, dias = LIMITES_DAS_METRICAS.DIAS_PADRAO) {
  return { de: diaDoInstante(instanteDoDia(hoje) - (dias - 1) * MS_POR_DIA), ate: hoje };
}

/**
 * Todos os dias do período, em ordem, para a série não ter buraco.
 *
 * @param {string} de
 * @param {string} ate
 * @returns {string[]}
 */
export function diasEntre(de, ate) {
  const total = diasDoPeriodo(de, ate);
  const inicio = instanteDoDia(de);

  return Array.from({ length: total }, (_, i) => diaDoInstante(inicio + i * MS_POR_DIA));
}

/**
 * Parte sobre o todo, de 0 a 1 com 3 casas; `null` sem base (não inventa 0%).
 *
 * @param {number} parte
 * @param {number} todo
 */
export function taxa(parte, todo) {
  return todo > 0 ? Math.round((parte / todo) * CASAS_DA_TAXA) / CASAS_DA_TAXA : null;
}

/**
 * @param {number | string | null | undefined} valor
 * @returns {number | null} segundos com uma casa; `null` quando não há amostra
 */
export function segundos(valor) {
  const numero = Number(valor);

  return valor === null || valor === undefined || !Number.isFinite(numero)
    ? null
    : Math.round(numero * CASAS_DO_TEMPO) / CASAS_DO_TEMPO;
}

/**
 * Um tempo medido: quantas conversas entraram na conta, a mediana e a média, em segundos.
 *
 * @param {{ amostra?: number, mediana?: unknown, media?: unknown } | undefined} linha
 */
export function tempoMedido(linha) {
  const amostra = Number(linha?.amostra ?? 0);

  return {
    amostra,
    medianaSegundos: amostra > 0 ? segundos(linha?.mediana) : null,
    mediaSegundos: amostra > 0 ? segundos(linha?.media) : null,
  };
}

/**
 * Série por dia sem buracos: dia sem conversa vem com zero.
 *
 * @param {string[]} dias
 * @param {{ data: string, conversas: number, mensagens: number }[]} linhasDeConversas
 * @param {{ data: string, mensagens: number }[]} linhasDeMensagens
 */
export function serieDoDia(dias, linhasDeConversas, linhasDeMensagens) {
  const conversas = new Map(linhasDeConversas.map((l) => [l.data, l.conversas]));
  const mensagens = new Map(linhasDeMensagens.map((l) => [l.data, l.mensagens]));

  return dias.map((data) => ({
    data,
    conversas: conversas.get(data) ?? 0,
    mensagensRecebidas: mensagens.get(data) ?? 0,
  }));
}

/**
 * Série por hora (0 a 23) sem buracos.
 *
 * @param {{ hora: number, conversas: number }[]} linhasDeConversas
 * @param {{ hora: number, mensagens: number }[]} linhasDeMensagens
 */
export function serieDaHora(linhasDeConversas, linhasDeMensagens) {
  const conversas = new Map(linhasDeConversas.map((l) => [l.hora, l.conversas]));
  const mensagens = new Map(linhasDeMensagens.map((l) => [l.hora, l.mensagens]));

  return Array.from({ length: HORAS_DO_DIA }, (_, hora) => ({
    hora,
    conversas: conversas.get(hora) ?? 0,
    mensagensRecebidas: mensagens.get(hora) ?? 0,
  }));
}
