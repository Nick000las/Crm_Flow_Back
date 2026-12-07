/**
 * @file Regra única de quem vê uma conversa (EQP-06): gestão vê tudo; o OPERADOR vê as suas e
 * as sem dono. Funções puras, usadas pelo socket (C12), pelas rotas do inbox e do envio e pela
 * mídia (S1-E05). O filtro SQL equivalente da lista é `recorteDoLeitor` (`inbox.service.js`).
 */
import { ROLES } from '#shared/constants/index.js';

import { PAPEIS_DE_GESTAO } from './constants.js';

/**
 * @typedef {object} Leitor
 * @property {string} usuarioId
 * @property {string} papel  `usuarios.role`
 *
 * @typedef {object} DonoDaConversa
 * @property {string | null} responsavelId  `conversas.usuario_atribuido_id`
 */

/** DONO e MASTER (D-C12-3). @param {string} papel */
export function ehGestao(papel) {
  return PAPEIS_DE_GESTAO.includes(papel);
}

/**
 * O leitor pode ver a conversa? Gestão: sempre. OPERADOR: atribuída a ele ou
 * sem dono. Qualquer outro papel (BOT incluso): não, por esta regra.
 *
 * @param {Leitor} leitor
 * @param {DonoDaConversa} conversa
 */
export function podeVerConversa(leitor, conversa) {
  if (ehGestao(leitor.papel)) {
    return true;
  }

  if (leitor.papel !== ROLES.OPERADOR) {
    return false;
  }

  return conversa.responsavelId === null || conversa.responsavelId === leitor.usuarioId;
}

/**
 * Quem recebe o aviso da conversa: a gestão sempre; o responsável, se houver;
 * todos os OPERADORes, se não houver.
 *
 * @param {DonoDaConversa} conversa
 * @returns {{ gestao: true, usuarioId: string | null, operadores: boolean }}
 */
export function publicoDaConversa(conversa) {
  return {
    gestao: true,
    usuarioId: conversa.responsavelId,
    operadores: conversa.responsavelId === null,
  };
}

/**
 * Na transferência de A para B, quem deixou de ver a conversa: A, se havia
 * responsável anterior e agora ela tem outro dono. Devolve `null` quando
 * ninguém perde o acesso (sem anterior, mesmo dono, ou conversa devolvida à
 * fila, que todo OPERADOR vê). Só um OPERADOR perde de fato: a gestão continua
 * vendo (o socket filtra pela sala de gestão).
 *
 * @param {{ responsavelAnteriorId?: string | null, responsavelId: string | null }} mudanca
 * @returns {string | null}
 */
export function quemPerdeuAcesso({ responsavelAnteriorId, responsavelId }) {
  if (!responsavelAnteriorId || responsavelId === null) {
    return null;
  }

  return responsavelAnteriorId === responsavelId ? null : responsavelAnteriorId;
}

/**
 * Na atribuição de uma conversa que estava sem dono a B, todo OPERADOR que não é B deixou de
 * vê-la (antes ela era da fila). Sem `responsavelAnteriorId` a conversa é tratada como vinda da
 * fila: quem atribui manda o anterior sempre que houver um.
 *
 * @param {{ responsavelAnteriorId?: string | null, responsavelId: string | null }} mudanca
 * @returns {boolean}
 */
export function operadoresPerderamAcesso({ responsavelAnteriorId, responsavelId }) {
  return !responsavelAnteriorId && responsavelId !== null;
}
