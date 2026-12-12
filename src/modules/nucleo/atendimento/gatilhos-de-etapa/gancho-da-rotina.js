/**
 * @file Gancho da rotina preferida por etapa (S2-A09, C15 v0) para a seleção de rotina da rodada:
 * a rodada pergunta por aqui, sem importar o service dos gatilhos (que lê o CRM e o banco). O
 * atendimento liga a implementação ao subir (`registro.js#ligarGanchoDasEtapas`); sem ela (teste
 * de unidade, processo que não ligou), não há sugestão e a rodada fica como antes.
 */

/** @type {(tenantId: string, conversaId: string | null) => Promise<string | null>} */
let preferidaDaConversa = async () => null;

/** @param {typeof preferidaDaConversa} gancho */
export function definirGanchoDaRotinaPreferida(gancho) {
  preferidaDaConversa = gancho;
}

/**
 * O id da rotina preferida na etapa do negócio da pessoa da conversa, ou `null`. Nunca lança.
 *
 * @param {string} tenantId
 * @param {string | null} conversaId
 * @returns {Promise<string | null>}
 */
export async function rotinaPreferidaPeloGancho(tenantId, conversaId) {
  try {
    return (await preferidaDaConversa(tenantId, conversaId)) ?? null;
  } catch {
    return null;
  }
}
