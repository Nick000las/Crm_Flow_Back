/**
 * @file Registro das regras da conferência da configuração (S2-AJ10). O catálogo é aberto: outros
 * trabalhos (S2-AJ08, S2-AJ09, F01) acrescentam regras com `registrarRegra`, sem tocar nas
 * existentes. Uma regra é pura: recebe o retrato da configuração e devolve as inconsistências.
 */
import { SEVERIDADES, TELAS_DA_CONFERENCIA } from './constants.js';

const ID_DA_REGRA = /^[a-z][a-z0-9_]{2,79}$/;

/**
 * @typedef {object} Inconsistencia
 * @property {string} regra  id estável da regra
 * @property {'bloqueia' | 'avisa'} severidade
 * @property {string} chave  `regra:item`, estável entre leituras (identifica a linha em conflito)
 * @property {string} titulo  o nome curto da regra
 * @property {string} oQue  o que está em conflito
 * @property {string} porQue  por que isso é um problema
 * @property {string} comoCorrigir  o que fazer
 * @property {string[]} [acoes]  os nomes das ações a liberar, quando o conserto é liberar ação
 * @property {{ tela: string, itemId: string | null, itemNome: string | null }} onde  a tela e o
 *   item em conflito (rotina, ferramenta, etapa ou política)
 *
 * @typedef {Omit<Inconsistencia, 'regra' | 'severidade' | 'chave' | 'titulo'> & { chaveDoItem?: string }} Achado
 *
 * @typedef {object} Regra
 * @property {string} id  estável: é o que fica no histórico de publicações
 * @property {'bloqueia' | 'avisa'} severidade
 * @property {string} titulo
 * @property {(retrato: any) => Achado[]} avaliar  pura, sem banco nem rede
 */

/** @type {Map<string, Regra>} */
const regras = new Map();

/**
 * Acrescenta uma regra ao catálogo. Id repetido ou fora do formato é erro de programação (lança).
 *
 * @param {Regra} regra
 * @returns {Regra}
 */
export function registrarRegra(regra) {
  if (!ID_DA_REGRA.test(regra?.id ?? '')) {
    throw new Error(`Regra de conferência com id inválido: "${regra?.id}".`);
  }

  if (!Object.values(SEVERIDADES).includes(regra.severidade)) {
    throw new Error(`Regra "${regra.id}" com severidade inválida.`);
  }

  if (typeof regra.avaliar !== 'function' || !regra.titulo) {
    throw new Error(`Regra "${regra.id}" sem título ou sem função de avaliação.`);
  }

  if (regras.has(regra.id)) {
    throw new Error(`Regra de conferência "${regra.id}" registrada duas vezes.`);
  }

  regras.set(regra.id, Object.freeze({ ...regra }));

  return regra;
}

/** Todas as regras, na ordem em que foram registradas. */
export function listarRegras() {
  return [...regras.values()];
}

/** @param {string} id */
export function obterRegra(id) {
  return regras.get(id) ?? null;
}

/** Só para testes: tira as regras de fora do catálogo base. @param {string} id */
export function removerRegra(id) {
  regras.delete(id);
}

export { SEVERIDADES, TELAS_DA_CONFERENCIA };
