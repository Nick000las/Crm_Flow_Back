/**
 * @file Janela de 24 h de uma conversa (S1-A08): exportada para o inbox (S1-E01) mostrar
 * `janelaAbertaAte`; o envio usa a mesma regra para recusar texto livre fora dela.
 */
import { JANELA_DE_SERVICO_MS } from '#modules/nucleo/atendimento/constants.js';

import { buscarConversaParaEnvio } from '../adapters/envio.repository.js';
import { janelaAbertaAte } from '../janela.js';

/**
 * A última mensagem recebida, a partir de `conversas.janela_24h_expira_em` (que o webhook de
 * entrada mantém como recebida + 24 h, sem voltar no tempo). Não usa `ultima_mensagem_em`,
 * que também avança com as mensagens de saída.
 *
 * @param {Date | string | null | undefined} janelaExpiraEm
 * @returns {Date | null}
 */
export function janelaDaConversaGravada(janelaExpiraEm) {
  if (janelaExpiraEm === null || janelaExpiraEm === undefined) {
    return null;
  }

  return janelaAbertaAte(new Date(new Date(janelaExpiraEm).getTime() - JANELA_DE_SERVICO_MS));
}

/**
 * Até quando a janela da conversa está aberta (`Date`, possivelmente já no passado) ou `null`
 * se o cliente nunca escreveu ou a conversa não existe neste tenant.
 *
 * @param {{ tenantId: string, conversaId: string }} pedido
 * @returns {Promise<Date | null>}
 */
export async function calcularJanelaAbertaAte({ tenantId, conversaId }) {
  const conversa = await buscarConversaParaEnvio(tenantId, conversaId);

  return janelaDaConversaGravada(conversa?.janelaExpiraEm);
}
