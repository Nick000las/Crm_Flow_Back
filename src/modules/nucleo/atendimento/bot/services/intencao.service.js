/**
 * @file Grava a intenção do cliente que o modelo devolveu na rodada (S1-C03, ENT-08).
 * @layer service
 */
import { gravarIntencaoDaConversa } from '../adapters/intencao.repository.js';

/**
 * Rodada sem intenção (IA barrada, com falha ou resposta inválida): fica a anterior. Nunca
 * lança: a decisão já está gravada e a resposta não pode se perder por causa da intenção.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, intencao?: string }} pedido
 * @returns {Promise<void>}
 */
export async function registrarIntencao(tenantId, { conversaId, intencao }) {
  if (!intencao) {
    return;
  }

  try {
    await gravarIntencaoDaConversa(tenantId, { conversaId, intencao });
  } catch {
    console.warn(
      `[atendimento] intenção não gravada: conversa ${conversaId} (tenant ${tenantId}): erro_no_banco`,
    );
  }
}
