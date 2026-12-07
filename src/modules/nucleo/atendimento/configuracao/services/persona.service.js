/**
 * @file Regra do tom e do nome do assistente (S1-G04, RESP-01/02): valida, grava e invalida o cache do contexto.
 */
import { LIMITES_DO_CONTEXTO } from '#modules/nucleo/atendimento/conhecimento/constants.js';
import { invalidarContextoDoNegocio } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import { validarNomeDoAssistente } from '#modules/nucleo/atendimento/conhecimento/limites.validacao.js';

import { gravarPersona, lerPersona } from '../adapters/persona.repository.js';
import { PERSONA_DO_ASSISTENTE_PADRAO, TONS_VALIDOS } from '../constants.js';

/**
 * Tom e nome como a tela os mostra. Sem linha gravada, vale o padrão do C11.
 *
 * @param {string} tenantId
 * @returns {Promise<{ nomeAssistente: string, tom: string, limiteDoNome: number, tons: string[] }>}
 */
export async function obterPersona(tenantId) {
  const gravada = await lerPersona(tenantId);

  return {
    nomeAssistente: gravada?.nomeAssistente ?? PERSONA_DO_ASSISTENTE_PADRAO.nomeAssistente,
    tom: gravada?.tom ?? PERSONA_DO_ASSISTENTE_PADRAO.tom,
    limiteDoNome: LIMITES_DO_CONTEXTO.NOME_DO_ASSISTENTE,
    tons: [...TONS_VALIDOS],
  };
}

/**
 * Valida (400 com o campo), grava sem os espaços das pontas e invalida o cache do contexto
 * depois do commit. Quem chama já garantiu o papel (DONO ou MASTER).
 *
 * @param {string} tenantId
 * @param {{ nomeAssistente: string, tom: string, usuarioId: string }} dados
 */
export async function definirPersona(tenantId, { nomeAssistente, tom, usuarioId }) {
  const nome = nomeAssistente.trim();

  validarNomeDoAssistente(nome);

  await gravarPersona(tenantId, { nomeAssistente: nome, tom, usuarioId });
  await invalidarContextoDoNegocio(tenantId);

  return obterPersona(tenantId);
}
