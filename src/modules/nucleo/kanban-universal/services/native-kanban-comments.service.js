/**
 * @file Valida autoria e conteúdo das operações de comentários dos cards.
 * @layer service
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { filtrarComAcessoAoQuadro } from '../adapters/board-members.repository.js';
import * as queries from '../adapters/kanban.repository.js';
import { montarNotificacoesComentario } from './kanban-notifications.service.js';
import { fail, present } from './native-kanban-state.service.js';

export async function commentListOperation(operation) {
  const { requireCard, tx, tenantId, id } = operation;

  requireCard();

  return (await queries.listCardComments(tx, { tenantId, cardId: id })).map(present);
}

export async function commentCreateOperation(operation) {
  const { requireCard, tx, tenantId, id, context, data, card, boards, notificar } = operation;

  requireCard();

  // Menção avisa com o título do card e o nome do quadro: só vale para quem pode abri-lo.
  const pedidos = data.mencionados ?? [];
  const mencionados = pedidos.length
    ? (await filtrarComAcessoAoQuadro(tx, tenantId, card.board_id, pedidos)).map((user) => user.id)
    : [];

  const created = present(
    (
      await queries.insertComment(tx, {
        tenantId,
        cardId: id,
        userId: context.userId,
        content: data.conteudo,
        mentionedIds: mencionados,
      })
    )[0],
  );
  const currentBoard = boards?.find((item) => item.id === card.board_id);

  notificar?.(
    montarNotificacoesComentario({
      board: currentBoard,
      card,
      comment: created,
      mencionados,
      actorId: context?.userId,
    }),
  );

  return created;
}

export async function commentDeleteOperation(operation) {
  const { tx, tenantId, id, action, context, resourceBoardId, data } = operation;

  const comment = (await queries.findComment(tx, { tenantId, commentId: id }))[0];

  if (!comment) {
    fail('Comentário não encontrado.');
  }

  if (
    (action === 'comment.update' || context.role === 'OPERADOR') &&
    comment.usuario_id !== context.userId
  ) {
    throw new AppError({
      code: ERROR_CODES.FORBIDDEN,
      statusCode: HTTP_STATUS.FORBIDDEN,
      message: 'Você só pode excluir seus comentários.',
    });
  }

  if (action === 'comment.update') {
    await queries.insertCommentActivity(tx, {
      tenantId,
      boardId: resourceBoardId,
      cardId: comment.card_id,
      actorId: context.userId,
    });

    return present(
      (await queries.updateComment(tx, { content: data.conteudo, tenantId, commentId: id }))[0],
    );
  }

  await queries.deleteComment(tx, { tenantId, commentId: id });

  return null;
}
