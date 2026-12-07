/**
 * @file Regra das instruções do bot (CFG-04): valida, grava e invalida o cache do contexto C11.
 */
import {
  invalidarContextoDoNegocio,
  LIMITES_DO_CONTEXTO,
  validarInstrucoes,
} from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';

import { gravarInstrucoes, lerInstrucoes } from '../adapters/instrucoes.repository.js';

/**
 * @param {string} tenantId
 * @returns {Promise<{ instrucoes: string, limite: number }>}
 */
export async function obterInstrucoes(tenantId) {
  return { instrucoes: await lerInstrucoes(tenantId), limite: LIMITES_DO_CONTEXTO.INSTRUCOES };
}

/**
 * Só o DONO grava (o controller confere o papel). Depois do commit, o contexto do C11 é
 * invalidado: a próxima resposta do bot já usa o texto novo.
 *
 * @param {string} tenantId
 * @param {{ instrucoes: string, usuarioId: string }} dados
 */
export async function definirInstrucoes(tenantId, dados) {
  validarInstrucoes(dados.instrucoes);

  await gravarInstrucoes(tenantId, dados);
  await invalidarContextoDoNegocio(tenantId);

  return obterInstrucoes(tenantId);
}
