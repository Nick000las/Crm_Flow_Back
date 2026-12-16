/**
 * @file Moderação da conversa (S2-G08, INB-09 e INB-10). Bloqueio do contato: bloqueado não recebe
 * bot, automação nem follow-up (o envio recusa o que não é da equipe); a mensagem recebida segue
 * registrada; desbloquear reverte; cada mudança fica na auditoria com quem fez. Mensagem ofensiva:
 * marca a mensagem recebida, sem apagar, e avisa o atendente responsável pelo sino.
 * Quem vê a conversa (EQP-06) consulta; DONO e OPERADOR mudam (o MASTER só lê).
 * @layer service
 */
import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';
import { MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/constants.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';

import {
  buscarConversaDaModeracao,
  buscarMensagemDaModeracao,
  definirBloqueioDoContato,
  definirOfensivaDaMensagem,
  lerBloqueioDoContato,
} from '../adapters/moderacao.repository.js';
import { MENSAGENS_DA_MODERACAO, TIPO_DE_NOTIFICACAO_OFENSIVA } from '../constants.js';

/** @typedef {{ tenantId: string, userId: string, role: string }} Leitor */

/**
 * A conversa existe no tenant e o leitor pode vê-la; fora disso 404 (não se revela a conversa de
 * outro).
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
async function conversaVisivel(leitor, conversaId) {
  const conversa = await buscarConversaDaModeracao(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado(MENSAGENS_DA_MODERACAO.CONVERSA_NAO_ENCONTRADA);
  }

  return conversa;
}

/**
 * GET /atendimento/conversas/:conversaId/contato/bloqueio: o estado e a auditoria do bloqueio.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export async function lerBloqueioDaConversa(leitor, conversaId) {
  const conversa = await conversaVisivel(leitor, conversaId);
  const { estado, eventos } = await lerBloqueioDoContato(leitor.tenantId, conversa.contatoId);

  return {
    bloqueado: estado.bloqueadoEm !== null,
    bloqueadoEm: estado.bloqueadoEm,
    bloqueadoPor: estado.bloqueadoPor,
    auditoria: eventos,
  };
}

/**
 * PUT /atendimento/conversas/:conversaId/contato/bloqueio (DONO e OPERADOR, pela rota). Quem já
 * está no estado pedido não gera evento. Avisa as telas que veem a conversa quando algo muda.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {{ bloqueado: boolean }} entrada
 */
export async function definirBloqueioDaConversa(leitor, conversaId, { bloqueado }) {
  const conversa = await conversaVisivel(leitor, conversaId);

  const { alterado } = await definirBloqueioDoContato(leitor.tenantId, {
    contatoId: conversa.contatoId,
    bloquear: bloqueado,
    usuarioId: leitor.userId,
  });

  if (alterado) {
    await avisarSemFalhar(leitor.tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);
  }

  return lerBloqueioDaConversa(leitor, conversaId);
}

/**
 * Avisa o atendente responsável pela conversa (sino). Quem marcou não se notifica. Sem
 * responsável, só a tela é atualizada. Falha do sino não desfaz a marca.
 *
 * @param {Leitor} leitor
 * @param {{ id: string, conversaId: string, responsavelId: string | null }} mensagem
 */
async function notificarOfensiva(leitor, mensagem) {
  if (!mensagem.responsavelId || mensagem.responsavelId === leitor.userId) {
    return;
  }

  try {
    await criarNotificacoes(leitor.tenantId, [
      {
        usuarioId: mensagem.responsavelId,
        modulo: MODULO_ATENDIMENTO,
        tipo: TIPO_DE_NOTIFICACAO_OFENSIVA,
        titulo: MENSAGENS_DA_MODERACAO.TITULO_OFENSIVA,
        corpo: 'Abra a conversa para ver a mensagem.',
        dados: { conversaId: mensagem.conversaId, mensagemId: mensagem.id },
        chaveDedup: `${TIPO_DE_NOTIFICACAO_OFENSIVA}:${mensagem.id}`,
      },
    ]);
  } catch {
    console.error(
      `[atendimento] aviso de mensagem ofensiva não notificado: mensagem ${mensagem.id} (tenant ${leitor.tenantId})`,
    );
  }
}

/**
 * PUT /atendimento/mensagens/:mensagemId/ofensiva (DONO e OPERADOR, pela rota). Só a mensagem
 * recebida pode ser marcada. Nada é apagado: a mensagem segue na conversa, com a marca.
 *
 * @param {Leitor} leitor
 * @param {string} mensagemId
 * @param {{ ofensiva: boolean }} entrada
 */
export async function marcarMensagemOfensiva(leitor, mensagemId, { ofensiva }) {
  const mensagem = await buscarMensagemDaModeracao(leitor.tenantId, mensagemId);

  if (
    !mensagem ||
    !podeVerConversa(
      { usuarioId: leitor.userId, papel: leitor.role },
      { responsavelId: mensagem.responsavelId },
    )
  ) {
    throw erroNaoEncontrado(MENSAGENS_DA_MODERACAO.MENSAGEM_NAO_ENCONTRADA);
  }

  if (mensagem.direcao !== 'entrada') {
    throw erroDeValidacao('mensagemId', MENSAGENS_DA_MODERACAO.SO_MENSAGEM_RECEBIDA);
  }

  const resultado = await definirOfensivaDaMensagem(leitor.tenantId, {
    mensagemId,
    ofensiva,
    usuarioId: leitor.userId,
  });

  if (resultado.alterado && ofensiva) {
    await notificarOfensiva(leitor, mensagem);
  }

  if (resultado.alterado) {
    await avisarSemFalhar(leitor.tenantId, mensagem.conversaId, TIPOS_DE_AVISO.CONVERSA);
  }

  return {
    id: mensagemId,
    ofensiva: resultado.ofensivaEm !== null,
    ofensivaEm: resultado.ofensivaEm,
    marcadaPor: resultado.marcadaPor,
  };
}
