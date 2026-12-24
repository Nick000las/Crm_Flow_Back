import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { filtrarComAcessoAoQuadro } from '../adapters/board-members.repository.js';
import * as queries from '../adapters/kanban.repository.js';
import { montarNotificacoesComentario } from './kanban-notifications.service.js';
import {
  commentCreateOperation,
  commentDeleteOperation,
  commentListOperation,
} from './native-kanban-comments.service.js';

vi.mock('../adapters/board-members.repository.js', () => ({
  filtrarComAcessoAoQuadro: vi.fn(),
}));

vi.mock('../adapters/kanban.repository.js', () => ({
  listCardComments: vi.fn(),
  insertComment: vi.fn(),
  findComment: vi.fn(),
  insertCommentActivity: vi.fn(),
  updateComment: vi.fn(),
  deleteComment: vi.fn(),
}));

vi.mock('./kanban-notifications.service.js', () => ({
  montarNotificacoesComentario: vi.fn(() => ['aviso']),
}));

const tx = {};

describe('comentários', () => {
  let operation;

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(queries.findComment).mockResolvedValue([
      { id: 'com', card_id: 'card', usuario_id: 'autor' },
    ]);

    vi.mocked(queries.updateComment).mockResolvedValue([{ id: 'com', tenant_id: 'tenant' }]);

    vi.mocked(filtrarComAcessoAoQuadro).mockImplementation(async (_tx, _tenant, _board, ids) =>
      ids.map((id) => ({ id })),
    );

    operation = {
      requireCard: vi.fn(),
      notificar: vi.fn(),
      tx,
      tenantId: 'tenant',
      id: 'com',
      resourceBoardId: 'board',
      context: { userId: 'autor', role: 'OPERADOR' },
      data: { conteudo: 'texto' },
      card: { id: 'card', board_id: 'board' },
      boards: [{ id: 'board' }],
    };
  });

  it('lista com o tenant, sem expô-lo', async () => {
    operation.id = 'card';
    vi.mocked(queries.listCardComments).mockResolvedValue([{ id: 'com', tenant_id: 'tenant' }]);

    await expect(commentListOperation(operation)).resolves.toEqual([{ id: 'com' }]);

    expect(queries.listCardComments).toHaveBeenCalledWith(tx, {
      tenantId: 'tenant',
      cardId: 'card',
    });
  });

  it('cria com o autor autenticado e notifica os mencionados', async () => {
    operation.id = 'card';
    operation.data = { conteudo: 'oi', mencionados: ['u2'], userId: 'intruso' };
    vi.mocked(queries.insertComment).mockResolvedValue([{ id: 'novo' }]);

    await commentCreateOperation(operation);

    expect(queries.insertComment).toHaveBeenCalledWith(tx, {
      tenantId: 'tenant',
      cardId: 'card',
      userId: 'autor',
      content: 'oi',
      mentionedIds: ['u2'],
    });

    expect(montarNotificacoesComentario).toHaveBeenCalledWith(
      expect.objectContaining({ mencionados: ['u2'], actorId: 'autor' }),
    );

    expect(operation.notificar).toHaveBeenCalledWith(['aviso']);
  });

  it.each([commentListOperation, commentCreateOperation])(
    'recusa card inexistente (%o)',
    async (run) => {
      operation.requireCard.mockImplementation(() => {
        throw Object.assign(new Error(), { statusCode: HTTP_STATUS.NOT_FOUND });
      });

      await expect(run(operation)).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
      expect(queries.insertComment).not.toHaveBeenCalled();
      expect(queries.listCardComments).not.toHaveBeenCalled();
    },
  );

  it('responde 404 para comentário inexistente no tenant', async () => {
    operation.action = 'comment.delete';
    vi.mocked(queries.findComment).mockResolvedValue([]);

    await expect(commentDeleteOperation(operation)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
    });

    expect(queries.findComment).toHaveBeenCalledWith(tx, { tenantId: 'tenant', commentId: 'com' });
    expect(queries.deleteComment).not.toHaveBeenCalled();
  });

  it.each([
    ['comment.delete', 'OPERADOR'],
    ['comment.update', 'OPERADOR'],
    ['comment.update', 'DONO'],
    ['comment.update', 'MASTER'],
  ])('%s de comentário alheio é negado a %s', async (action, role) => {
    operation.action = action;
    operation.context = { userId: 'outro', role };

    await expect(commentDeleteOperation(operation)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
    });

    expect(queries.deleteComment).not.toHaveBeenCalled();
    expect(queries.updateComment).not.toHaveBeenCalled();
  });

  it.each([
    ['OPERADOR', 'autor'],
    ['DONO', 'outro'],
    ['MASTER', 'outro'],
  ])('%s (%s) pode excluir', async (role, userId) => {
    operation.action = 'comment.delete';
    operation.context = { userId, role };

    await expect(commentDeleteOperation(operation)).resolves.toBeNull();

    expect(queries.deleteComment).toHaveBeenCalledWith(tx, {
      tenantId: 'tenant',
      commentId: 'com',
    });
  });

  it('o autor edita e a alteração entra no histórico', async () => {
    operation.action = 'comment.update';

    await expect(commentDeleteOperation(operation)).resolves.toEqual({ id: 'com' });

    expect(queries.insertCommentActivity).toHaveBeenCalledWith(tx, {
      tenantId: 'tenant',
      boardId: 'board',
      cardId: 'card',
      actorId: 'autor',
    });

    expect(queries.updateComment).toHaveBeenCalledWith(tx, {
      content: 'texto',
      tenantId: 'tenant',
      commentId: 'com',
    });
  });
});

describe('menções no comentário', () => {
  it('grava e avisa só quem pode abrir o quadro', async () => {
    vi.mocked(filtrarComAcessoAoQuadro).mockResolvedValue([{ id: 'da-equipe' }]);
    vi.mocked(queries.insertComment).mockResolvedValue([{ id: 'com', tenant_id: 'tenant' }]);

    await commentCreateOperation({
      requireCard: vi.fn(),
      notificar: vi.fn(),
      tx,
      tenantId: 'tenant',
      id: 'card',
      context: { userId: 'autor', role: 'OPERADOR' },
      data: { conteudo: 'texto', mencionados: ['da-equipe', 'de-fora'] },
      card: { id: 'card', board_id: 'board' },
    });

    expect(filtrarComAcessoAoQuadro).toHaveBeenCalledWith(tx, 'tenant', 'board', [
      'da-equipe',
      'de-fora',
    ]);

    expect(queries.insertComment).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ mentionedIds: ['da-equipe'] }),
    );

    expect(montarNotificacoesComentario).toHaveBeenCalledWith(
      expect.objectContaining({ mencionados: ['da-equipe'] }),
    );
  });
});
