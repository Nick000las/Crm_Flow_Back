/**
 * @file Função pura do S1-G05: expande os feriados cadastrados (fixos e de repetição anual)
 * em datas concretas para a janela do contexto do bot (C11).
 */
import { TEMPO } from './constants.js';

const { MS_POR_DIA } = TEMPO;
const TAMANHO_DO_ANO = 4;
const POSICAO_DO_MES_E_DIA = 5;
const TAMANHO_DA_DATA = 10;

/**
 * Janela do contexto: de ontem (a cauda de um turno que cruza a meia-noite olha a véspera) até
 * `DIAS_A_FRENTE` dias depois de hoje.
 */
export const JANELA_DOS_FERIADOS = Object.freeze({
  DIAS_ATRAS: 1,
  DIAS_A_FRENTE: TEMPO.DIAS_DA_BUSCA,
});

/**
 * @typedef {{ data: string, nome: string, repetir: boolean }} FeriadoCadastrado
 */

/** @param {string} data  `AAAA-MM-DD` */
const existe = (data) => {
  const instante = new Date(`${data}T00:00:00Z`);

  return !Number.isNaN(instante.getTime()) && instante.toISOString().startsWith(data);
};

/**
 * `AAAA-MM-DD` válido no calendário (rejeita 2026-02-30).
 *
 * @param {unknown} data
 */
export const ehDataValida = (data) =>
  typeof data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data) && existe(data);

/**
 * @param {string} data
 * @param {number} dias
 */
const deslocar = (data, dias) =>
  new Date(new Date(`${data}T00:00:00Z`).getTime() + dias * MS_POR_DIA)
    .toISOString()
    .slice(0, TAMANHO_DA_DATA);

/**
 * Datas concretas dentro da janela. Feriado fixo entra se a data cai na janela; o de repetição
 * anual entra a cada ano que cai na janela (29/02 só em ano bissexto). Se um fixo e um de
 * repetição caem no mesmo dia, sai uma data só (a de nome do fixo). Ordenado por data.
 *
 * @param {FeriadoCadastrado[]} feriados
 * @param {string} hoje  data de hoje no fuso da empresa (`AAAA-MM-DD`)
 * @returns {{ data: string, nome: string }[]}
 */
export function expandirFeriados(feriados, hoje) {
  const inicio = deslocar(hoje, -JANELA_DOS_FERIADOS.DIAS_ATRAS);
  const fim = deslocar(hoje, JANELA_DOS_FERIADOS.DIAS_A_FRENTE);
  const primeiroAno = Number(inicio.slice(0, TAMANHO_DO_ANO));
  const ultimoAno = Number(fim.slice(0, TAMANHO_DO_ANO));
  /** @type {Map<string, string>} */
  const porData = new Map();
  const dentro = (/** @type {string} */ data) => data >= inicio && data <= fim;

  // Fixos primeiro: em empate de data, o nome do fixo vence.
  for (const { data, nome } of feriados.filter((item) => !item.repetir)) {
    if (dentro(data)) {
      porData.set(data, nome);
    }
  }

  for (const { data, nome } of feriados.filter((item) => item.repetir)) {
    for (let ano = primeiroAno; ano <= ultimoAno; ano += 1) {
      const doAno = `${String(ano).padStart(TAMANHO_DO_ANO, '0')}-${data.slice(POSICAO_DO_MES_E_DIA)}`;

      if (existe(doAno) && dentro(doAno) && !porData.has(doAno)) {
        porData.set(doAno, nome);
      }
    }
  }

  return [...porData.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([data, nome]) => ({ data, nome }));
}
