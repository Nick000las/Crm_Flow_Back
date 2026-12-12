/**
 * @file SERVICE: a fonte de uma resposta do bot na conversa (S2-C04): quem vê a conversa (EQP-06)
 * lê de onde veio a resposta, a partir da auditoria da rodada que a enviou. Só leitura; não
 * registra texto em log.
 * @layer service
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { lerDonoDaConversa } from '#modules/nucleo/atendimento/bot/adapters/rascunhos.repository.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';

import {
  buscarRodadaDaMensagemDoBot,
  buscarTrechosDaFonte,
} from '../adapters/fonte-da-resposta.repository.js';
import { montarFonteDaResposta, trechoIdsDaFonte } from '../fonte-da-resposta.js';

/**
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 */

/**
 * GET: a fonte de uma mensagem do bot. Conversa que o leitor não vê (ou de outro tenant): 404. Mensagem
 * que não saiu de uma rodada do bot: 404.
 *
 * @param {Leitor} leitor
 * @param {{ conversaId: string, mensagemId: string }} alvo
 */
export async function consultarFonteDaResposta(leitor, { conversaId, mensagemId }) {
  const conversa = await lerDonoDaConversa(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado('Conversa não encontrada');
  }

  const rodada = await buscarRodadaDaMensagemDoBot(leitor.tenantId, { conversaId, mensagemId });

  if (!rodada) {
    throw erroNaoEncontrado('Esta mensagem não tem fonte registrada');
  }

  const trechos = await buscarTrechosDaFonte(leitor.tenantId, trechoIdsDaFonte(rodada.fontes));

  return montarFonteDaResposta(
    { ...rodada, rodadaId: rodada.rodadaId, mensagemId: rodada.mensagemId },
    trechos,
  );
}
