/**
 * @file SERVICE: regra de agendamento AG-06 (antecedência mínima e máxima, limite por dia). Vale
 * a regra do recurso, se houver; senão a padrão da empresa; senão `REGRA_PADRAO`.
 */
import { buscarRecurso } from '../adapters/agenda-recursos.repository.js';
import {
  buscarRegra,
  gravarRegra,
  listarRegras as listarRegrasRepository,
  removerRegraDoRecurso,
} from '../adapters/agenda-regras.repository.js';
import { REGRA_PADRAO } from '../constants.js';
import { erroRecursoNaoEncontrado, erroRegraNaoEncontrada } from './erros.js';

/**
 * @typedef {object} RegraDeAgendamento
 * @property {number} antecedenciaMinimaMinutos  só agenda daqui a, no mínimo, isso
 * @property {number | null} antecedenciaMaximaDias  só agenda até daqui a isso; `null` = sem limite
 * @property {number | null} limitePorDia  agendamentos ativos por dia local; `null` = sem limite
 */

/**
 * @param {import('../adapters/agenda-regras.repository.js').RegraRow} linha
 * @returns {RegraDeAgendamento}
 */
function formatarRegra(linha) {
  return {
    antecedenciaMinimaMinutos: linha.antecedencia_minima_minutos,
    antecedenciaMaximaDias: linha.antecedencia_maxima_dias,
    limitePorDia: linha.limite_por_dia,
  };
}

async function garantirRecurso(tenantId, recursoId) {
  if (!(await buscarRecurso(tenantId, recursoId))) {
    throw erroRecursoNaoEncontrado();
  }
}

/**
 * A regra efetiva de um recurso: a dele, a padrão da empresa ou a do código.
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<RegraDeAgendamento & { origem: 'recurso' | 'empresa' | 'padrao' }>}
 */
export async function obterRegraEfetiva(tenantId, recursoId) {
  const doRecurso = await buscarRegra(tenantId, recursoId);

  if (doRecurso) {
    return { ...formatarRegra(doRecurso), origem: 'recurso' };
  }

  const daEmpresa = await buscarRegra(tenantId, null);

  if (daEmpresa) {
    return { ...formatarRegra(daEmpresa), origem: 'empresa' };
  }

  return { ...REGRA_PADRAO, origem: 'padrao' };
}

/**
 * A regra padrão da empresa e as exceções por recurso.
 *
 * @param {string} tenantId
 * @returns {Promise<{ padrao: RegraDeAgendamento, padraoDoSistema: boolean,
 *   porRecurso: (RegraDeAgendamento & { recursoId: string })[] }>}
 */
export async function listarRegras(tenantId) {
  const linhas = await listarRegrasRepository(tenantId);
  const padrao = linhas.find((linha) => linha.recurso_id === null);

  return {
    padrao: padrao ? formatarRegra(padrao) : { ...REGRA_PADRAO },
    padraoDoSistema: !padrao,
    porRecurso: linhas
      .filter((linha) => linha.recurso_id !== null)
      .map((linha) => ({ recursoId: linha.recurso_id, ...formatarRegra(linha) })),
  };
}

/**
 * Define a regra padrão da empresa.
 *
 * @param {string} tenantId
 * @param {RegraDeAgendamento} regra
 * @returns {Promise<RegraDeAgendamento>}
 */
export async function definirRegraPadrao(tenantId, regra) {
  return formatarRegra(await gravarRegra(tenantId, null, regra));
}

/**
 * Define a exceção de um recurso (substitui a padrão inteira para ele).
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @param {RegraDeAgendamento} regra
 * @returns {Promise<RegraDeAgendamento>}
 */
export async function definirRegraDoRecurso(tenantId, recursoId, regra) {
  await garantirRecurso(tenantId, recursoId);

  return formatarRegra(await gravarRegra(tenantId, recursoId, regra));
}

/**
 * Tira a exceção do recurso: volta a valer a regra padrão.
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<{ removido: true }>}
 */
export async function removerRegraDoRecursoPorId(tenantId, recursoId) {
  await garantirRecurso(tenantId, recursoId);

  if (!(await removerRegraDoRecurso(tenantId, recursoId))) {
    throw erroRegraNaoEncontrada();
  }

  return { removido: true };
}
