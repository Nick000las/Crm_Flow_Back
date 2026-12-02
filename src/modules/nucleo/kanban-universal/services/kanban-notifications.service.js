/**
 * @file Monta e persiste notificações in-app (sino) para eventos relevantes dos quadros Kanban.
 * @layer service
 */
import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';

import { NOTIFICACOES_KANBAN } from '../constants.js';

const MAX_RESUMO_BLOQUEIO = 90;

/** @param {string | undefined | null} texto */
function resumirTexto(texto, limite = MAX_RESUMO_BLOQUEIO) {
  const limpo = typeof texto === 'string' ? texto.trim() : '';

  if (limpo.length <= limite) {
    return limpo;
  }

  return `${limpo.slice(0, limite - 1).trimEnd()}…`;
}

/** @param {unknown} valor */
function carimboDeVersao(valor) {
  if (valor instanceof Date) {
    return String(valor.getTime());
  }

  if (typeof valor === 'string' && valor) {
    const ms = Date.parse(valor);

    return Number.isNaN(ms) ? valor : String(ms);
  }

  return String(Date.now());
}

/**
 * Destinatários únicos, válidos e diferentes de quem executou a ação.
 *
 * @param {(string | null | undefined)[]} candidatos
 * @param {string | null | undefined} actorId
 * @param {Set<string>} [excluir]
 * @returns {string[]}
 */
function destinatariosUnicos(candidatos, actorId, excluir = new Set()) {
  const vistos = new Set();

  for (const id of candidatos) {
    if (typeof id === 'string' && id && id !== actorId && !excluir.has(id)) {
      vistos.add(id);
    }
  }

  return [...vistos];
}

/** @param {Record<string, any> | undefined} board */
function nomeDoQuadro(board) {
  return board?.nome?.trim() || 'Quadro Kanban';
}

/**
 * @param {{
 *   board?: { id?: string, nome?: string },
 *   card: { id: string, boardId: string, titulo: string, responsavelId?: string | null },
 *   actorId?: string | null,
 * }} dados
 */
export function montarNotificacoesCriacaoCard({ board, card, actorId }) {
  const destinatarios = destinatariosUnicos([card.responsavelId], actorId);

  if (destinatarios.length === 0) {
    return [];
  }

  const quadro = nomeDoQuadro(board);

  return destinatarios.map((usuarioId) => ({
    usuarioId,
    modulo: NOTIFICACOES_KANBAN.MODULO,
    tipo: NOTIFICACOES_KANBAN.CARD_ATRIBUIDO,
    titulo: 'Card atribuído a você',
    corpo: `"${card.titulo}" em ${quadro}`,
    dados: { boardId: card.boardId, cardId: card.id },
    chaveDedup: `${NOTIFICACOES_KANBAN.CARD_ATRIBUIDO}:${card.id}:${usuarioId}:criado`,
  }));
}

/**
 * @param {{
 *   board?: { id?: string, nome?: string },
 *   anterior: Record<string, any>,
 *   atual: {
 *     id: string,
 *     boardId: string,
 *     titulo: string,
 *     responsavelId?: string | null,
 *     dadosExtras?: Record<string, any>,
 *     updatedAt?: Date | string,
 *   },
 *   actorId?: string | null,
 * }} dados
 */
export function montarNotificacoesAtualizacaoCard({ board, anterior, atual, actorId }) {
  const itens = [];
  const quadro = nomeDoQuadro(board);
  const versao = carimboDeVersao(atual.updatedAt);

  if (
    atual.responsavelId &&
    atual.responsavelId !== anterior.responsavel_id &&
    atual.responsavelId !== actorId
  ) {
    itens.push({
      usuarioId: atual.responsavelId,
      modulo: NOTIFICACOES_KANBAN.MODULO,
      tipo: NOTIFICACOES_KANBAN.CARD_ATRIBUIDO,
      titulo: 'Card atribuído a você',
      corpo: `"${atual.titulo}" em ${quadro}`,
      dados: { boardId: atual.boardId, cardId: atual.id },
      chaveDedup: `${NOTIFICACOES_KANBAN.CARD_ATRIBUIDO}:${atual.id}:${atual.responsavelId}:${versao}`,
    });
  }

  const bloqueioAntes = anterior.dados_extras?.bloqueio?.trim() ?? '';
  const bloqueioDepois = atual.dadosExtras?.bloqueio?.trim() ?? '';
  const responsavelBloqueioAntes = anterior.dados_extras?.bloqueioResponsavelId ?? null;
  const responsavelBloqueioDepois = atual.dadosExtras?.bloqueioResponsavelId ?? null;

  if (
    bloqueioDepois &&
    (bloqueioDepois !== bloqueioAntes || responsavelBloqueioDepois !== responsavelBloqueioAntes)
  ) {
    const seguidores = Array.isArray(atual.dadosExtras?.seguidores)
      ? atual.dadosExtras.seguidores
      : [];
    const destinatarios = destinatariosUnicos(
      [atual.responsavelId, responsavelBloqueioDepois, ...seguidores],
      actorId,
    );
    const resumo = resumirTexto(bloqueioDepois);

    for (const usuarioId of destinatarios) {
      itens.push({
        usuarioId,
        modulo: NOTIFICACOES_KANBAN.MODULO,
        tipo: NOTIFICACOES_KANBAN.CARD_BLOQUEADO,
        titulo: 'Card bloqueado',
        corpo: `"${atual.titulo}" em ${quadro}: ${resumo}`,
        dados: { boardId: atual.boardId, cardId: atual.id },
        chaveDedup: `${NOTIFICACOES_KANBAN.CARD_BLOQUEADO}:${atual.id}:${versao}`,
      });
    }
  }

  return itens;
}

/**
 * @param {{
 *   board?: { id?: string, nome?: string },
 *   anterior: Record<string, any>,
 *   atual: {
 *     id: string,
 *     boardId: string,
 *     colunaId: string,
 *     titulo: string,
 *     responsavelId?: string | null,
 *     dadosExtras?: Record<string, any>,
 *     updatedAt?: Date | string,
 *   },
 *   colunaDestino: { id: string, nome?: string },
 *   actorId?: string | null,
 * }} dados
 */
export function montarNotificacoesMovimentacaoCard({
  board,
  anterior,
  atual,
  colunaDestino,
  actorId,
}) {
  if (anterior.coluna_id === colunaDestino.id) {
    return [];
  }

  const itens = [];
  const quadro = nomeDoQuadro(board);
  const versao = carimboDeVersao(atual.updatedAt);
  const jaNotificados = new Set();

  if (
    atual.responsavelId &&
    atual.responsavelId !== anterior.responsavel_id &&
    atual.responsavelId !== actorId
  ) {
    jaNotificados.add(atual.responsavelId);

    itens.push({
      usuarioId: atual.responsavelId,
      modulo: NOTIFICACOES_KANBAN.MODULO,
      tipo: NOTIFICACOES_KANBAN.CARD_ATRIBUIDO,
      titulo: 'Card atribuído a você',
      corpo: `"${atual.titulo}" em ${quadro}`,
      dados: { boardId: atual.boardId, cardId: atual.id, colunaId: colunaDestino.id },
      chaveDedup: `${NOTIFICACOES_KANBAN.CARD_ATRIBUIDO}:${atual.id}:${atual.responsavelId}:${versao}`,
    });
  }

  const seguidores = Array.isArray(atual.dadosExtras?.seguidores)
    ? atual.dadosExtras.seguidores
    : [];
  const destinatarios = destinatariosUnicos(
    [atual.responsavelId, ...seguidores],
    actorId,
    jaNotificados,
  );
  const etapa = colunaDestino.nome?.trim() || 'outra coluna';

  for (const usuarioId of destinatarios) {
    itens.push({
      usuarioId,
      modulo: NOTIFICACOES_KANBAN.MODULO,
      tipo: NOTIFICACOES_KANBAN.CARD_MOVIDO,
      titulo: 'Card movido de etapa',
      corpo: `"${atual.titulo}" foi para "${etapa}" (${quadro})`,
      dados: { boardId: atual.boardId, cardId: atual.id, colunaId: colunaDestino.id },
      chaveDedup: `${NOTIFICACOES_KANBAN.CARD_MOVIDO}:${atual.id}:${colunaDestino.id}:${versao}`,
    });
  }

  return itens;
}

/**
 * @param {{
 *   board?: { id?: string, nome?: string },
 *   card: Record<string, any>,
 *   comment: { id: string },
 *   mencionados?: string[],
 *   actorId?: string | null,
 * }} dados
 */
export function montarNotificacoesComentario({ board, card, comment, mencionados = [], actorId }) {
  const itens = [];
  const quadro = nomeDoQuadro(board);
  const mencionadosUnicos = destinatariosUnicos(mencionados, actorId);
  const jaNotificados = new Set(mencionadosUnicos);

  for (const usuarioId of mencionadosUnicos) {
    itens.push({
      usuarioId,
      modulo: NOTIFICACOES_KANBAN.MODULO,
      tipo: NOTIFICACOES_KANBAN.MENCAO,
      titulo: 'Você foi mencionado em um card',
      corpo: `"${card.titulo}" em ${quadro}`,
      dados: { boardId: card.board_id, cardId: card.id, commentId: comment.id },
      chaveDedup: `${NOTIFICACOES_KANBAN.MENCAO}:${comment.id}`,
    });
  }

  const seguidores = Array.isArray(card.dados_extras?.seguidores)
    ? card.dados_extras.seguidores
    : [];
  const interessados = destinatariosUnicos(
    [card.responsavel_id, ...seguidores],
    actorId,
    jaNotificados,
  );

  for (const usuarioId of interessados) {
    itens.push({
      usuarioId,
      modulo: NOTIFICACOES_KANBAN.MODULO,
      tipo: NOTIFICACOES_KANBAN.COMENTARIO,
      titulo: 'Novo comentário no card',
      corpo: `"${card.titulo}" em ${quadro}`,
      dados: { boardId: card.board_id, cardId: card.id, commentId: comment.id },
      chaveDedup: `${NOTIFICACOES_KANBAN.COMENTARIO}:${comment.id}`,
    });
  }

  return itens;
}

/**
 * Monta notificações in-app para prazos vencendo hoje e próximas ações pendentes.
 *
 * @param {{
 *   kind: 'due' | 'next_action',
 *   card_id: string,
 *   board_id: string,
 *   usuario_id: string,
 *   card_titulo: string,
 *   board_nome?: string | null,
 *   data_ref?: string | null,
 *   acao_titulo?: string | null,
 * }[]} lembretes
 */
export function montarNotificacoesLembretes(lembretes) {
  return (lembretes ?? [])
    .filter((item) => item.usuario_id && item.card_id && item.board_id)
    .map((item) => {
      const quadro = item.board_nome?.trim() || 'Quadro Kanban';

      if (item.kind === 'next_action') {
        const acao = item.acao_titulo?.trim();

        return {
          usuarioId: item.usuario_id,
          modulo: NOTIFICACOES_KANBAN.MODULO,
          tipo: NOTIFICACOES_KANBAN.PROXIMA_ACAO,
          titulo: 'Próxima ação pendente',
          corpo: acao
            ? `${acao} — "${item.card_titulo}" (${quadro})`
            : `"${item.card_titulo}" em ${quadro}`,
          dados: { boardId: item.board_id, cardId: item.card_id },
          chaveDedup: `${NOTIFICACOES_KANBAN.PROXIMA_ACAO}:${item.card_id}:${item.usuario_id}:${item.data_ref ?? ''}:${acao ?? ''}`,
        };
      }

      return {
        usuarioId: item.usuario_id,
        modulo: NOTIFICACOES_KANBAN.MODULO,
        tipo: NOTIFICACOES_KANBAN.PRAZO_HOJE,
        titulo: 'Card com prazo hoje',
        corpo: `"${item.card_titulo}" vence hoje (${quadro})`,
        dados: { boardId: item.board_id, cardId: item.card_id },
        chaveDedup: `${NOTIFICACOES_KANBAN.PRAZO_HOJE}:${item.card_id}:${item.usuario_id}:${item.data_ref ?? ''}`,
      };
    });
}

/**
 * Grava as notificações fora da transação do quadro. Falha aqui nunca derruba a
 * operação principal do Kanban.
 *
 * @param {string} tenantId
 * @param {import('#core/notificacoes/notificacoes.repository.js').NovaNotificacao[]} itens
 */
export async function enviarNotificacoesKanban(tenantId, itens) {
  if (!itens.length) {
    return 0;
  }

  try {
    return await criarNotificacoes(tenantId, itens);
  } catch {
    return 0;
  }
}
