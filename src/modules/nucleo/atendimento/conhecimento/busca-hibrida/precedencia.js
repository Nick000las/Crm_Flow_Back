/**
 * @file Ponto de extensão da precedência entre fontes (S2-AJ08) na base de conhecimento: os
 * documentos (RAG) são a fonte MAIS FRACA da ordem fixa (regra do dono > catálogo e orçamento >
 * rotina > documentos), então nada aqui promove um trecho. O trecho que diverge de fonte superior
 * (decidido em código por `bot/precedencia`, antes de chamar a IA) sai do prompt e das fontes da
 * auditoria; os demais seguem na ordem do ranking. Funções puras.
 */
import { blocoDoConhecimento } from './prompt.js';

/**
 * A chave de um trecho na precedência (a mesma de `documento:<doc>#<trecho>` da auditoria).
 *
 * @param {{ documentoId: string, trechoId: string }} trecho
 */
export const chaveDoTrecho = (trecho) => `${trecho.documentoId}#${trecho.trechoId}`;

/**
 * Os trechos na ordem do ranking, sem os que divergem de fonte superior. Sem `divergentes` (a
 * busca, que ainda não conhece as outras fontes): a mesma lista.
 *
 * @template {{ documentoId: string, trechoId: string }} T
 * @param {T[]} trechos
 * @param {Set<string> | null} [divergentes]  chaves `documentoId#trechoId` a retirar
 * @returns {T[]}
 */
export function ordenarPorPrecedencia(trechos, divergentes = null) {
  if (!divergentes || divergentes.size === 0) {
    return trechos;
  }

  return trechos.filter((trecho) => !divergentes.has(chaveDoTrecho(trecho)));
}

/**
 * O conhecimento da rodada sem os trechos divergentes: o bloco do prompt é refeito só com os que
 * ficaram e as fontes da auditoria (S2-C04) só listam esses. Nada a retirar: o MESMO objeto.
 *
 * @template {{ bloco: string | null, fontes: any, trechos?: any[] }} C
 * @param {C} conhecimento
 * @param {Set<string>} divergentes
 * @returns {C}
 */
export function conhecimentoPorPrecedencia(conhecimento, divergentes) {
  if (!divergentes || divergentes.size === 0 || !conhecimento?.trechos?.length) {
    return conhecimento;
  }

  const trechos = ordenarPorPrecedencia(conhecimento.trechos, divergentes);

  return {
    ...conhecimento,
    trechos,
    bloco: blocoDoConhecimento(trechos),
    fontes: conhecimento.fontes
      ? {
          ...conhecimento.fontes,
          trechos: ordenarPorPrecedencia(conhecimento.fontes.trechos ?? [], divergentes),
        }
      : null,
  };
}
