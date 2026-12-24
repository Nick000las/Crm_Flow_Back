/* eslint-disable no-magic-numbers -- contagens, datas e status literais nos casos */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as queries from '../adapters/kanban.repository.js';
import { listarParticipantes } from './board-members.service.js';
import {
  boardCreateOperation,
  boardDeleteOperation,
  boardGetOperation,
  boardMembersOperation,
  boardMembersUpdateOperation,
  boardUpdateOperation,
  membersOperation,
} from './native-kanban-boards.service.js';

vi.mock('../adapters/kanban.repository.js', () => ({
  countBoardComments: vi.fn(),
  insertBoard: vi.fn(),
  insertInitialColumns: vi.fn(),
  updateBoardName: vi.fn(),
  deleteBoardCards: vi.fn(),
  deleteBoard: vi.fn(),
  listActiveUsers: vi.fn(),
}));

vi.mock('./board-members.service.js', () => ({ listarParticipantes: vi.fn() }));

const tx = {};
const naoEncontrado = () => {
  throw Object.assign(new Error(), { statusCode: HTTP_STATUS.NOT_FOUND });
};

describe('operações de quadro', () => {
  let operation;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(listarParticipantes).mockResolvedValue([]);
    vi.mocked(queries.countBoardComments).mockResolvedValue([]);

    operation = {
      requireBoard: vi.fn(),
      saveTeamWithActor: vi.fn().mockResolvedValue([{ id: 'user' }]),
      tx,
      tenantId: 'tenant',
      id: 'board',
      context: { userId: 'user', role: 'OPERADOR' },
      board: { id: 'board', tenant_id: 'tenant', board_type: 'projetos' },
      columns: [
        { id: 'c1', board_id: 'board' },
        { id: 'x', board_id: 'outro' },
      ],
      cards: [
        { id: 'a', board_id: 'board', coluna_id: 'c1' },
        { id: 'm', board_id: 'board', coluna_id: 'c1', dados_extras: { modelo: true } },
      ],
      withDependencies: (row) => ({ id: row.id }),
    };
  });

  it('monta o quadro separando modelos, contando comentários e sem expor o tenant', async () => {
    vi.mocked(queries.countBoardComments).mockResolvedValue([{ card_id: 'a', total: 3 }]);

    const result = await boardGetOperation(operation);

    expect(result).not.toHaveProperty('tenantId');
    expect(result.boardType).toBe('projetos');
    expect(result.modelos.map((item) => item.id)).toEqual(['m']);
    expect(result.colunas).toHaveLength(1);
    expect(result.colunas[0].cards).toEqual([{ id: 'a', commentsCount: 3 }]);

    expect(queries.countBoardComments).toHaveBeenCalledWith(tx, {
      tenantId: 'tenant',
      boardId: 'board',
    });
  });

  it.each([
    ['OPERADOR', 'leitor', false],
    ['OPERADOR', 'editor', true],
    ['DONO', 'leitor', true],
    ['MASTER', undefined, true],
  ])('canEdit para %s com permissão %s é %s', async (role, permissao, esperado) => {
    operation.context.role = role;
    vi.mocked(listarParticipantes).mockResolvedValue([{ id: 'user', permissao }]);

    await expect(boardGetOperation(operation)).resolves.toMatchObject({ canEdit: esperado });
  });

  it.each([
    ['board.get', boardGetOperation],
    ['board.members', boardMembersOperation],
    ['board.members.update', boardMembersUpdateOperation],
    ['board.update', boardUpdateOperation],
    ['board.delete', boardDeleteOperation],
  ])('%s recusa quadro inexistente sem tocar o repository', async (_, run) => {
    operation.requireBoard.mockImplementation(naoEncontrado);
    operation.data = {};

    await expect(run(operation)).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    for (const query of Object.values(queries)) {
      expect(query).not.toHaveBeenCalled();
    }

    expect(operation.saveTeamWithActor).not.toHaveBeenCalled();
  });

  it('lista a equipe do quadro no tenant', async () => {
    await boardMembersOperation(operation);

    expect(listarParticipantes).toHaveBeenCalledWith(tx, 'tenant', 'board');
  });

  it('atualiza a equipe preservando o autor', async () => {
    operation.data = { participantes: ['u2'], permissoes: [{ id: 'u2', permissao: 'leitor' }] };

    await boardMembersUpdateOperation(operation);

    expect(operation.saveTeamWithActor).toHaveBeenCalledWith(
      'board',
      ['u2'],
      operation.data.permissoes,
    );
  });

  it('cria o quadro com o autor uma única vez e publica o id no evento', async () => {
    vi.mocked(queries.insertBoard).mockResolvedValue([{ id: 'novo' }]);
    operation.change = {};
    operation.data = { nome: 'Projeto', boardType: 'projetos', participantes: ['user', 'u2'] };

    await boardCreateOperation(operation);

    expect(queries.insertBoard).toHaveBeenCalledWith(tx, {
      tenantId: 'tenant',
      name: 'Projeto',
      boardType: 'projetos',
    });

    expect(operation.change.boardId).toBe('novo');
    expect(operation.saveTeamWithActor).toHaveBeenCalledWith('novo', ['user', 'u2'], undefined);
    expect(queries.insertInitialColumns).not.toHaveBeenCalled();
  });

  it('ao renomear sem lista mantém só os participantes ativos', async () => {
    vi.mocked(queries.updateBoardName).mockResolvedValue([{ id: 'board', nome: 'Novo' }]);

    vi.mocked(listarParticipantes).mockResolvedValue([
      { id: 'u1', ativo: true },
      { id: 'u2', ativo: false },
    ]);

    operation.data = { nome: 'Novo' };

    await expect(boardUpdateOperation(operation)).resolves.toMatchObject({ nome: 'Novo' });
    expect(operation.saveTeamWithActor).toHaveBeenCalledWith('board', ['u1'], undefined);
  });

  it('exclui os cards antes do quadro, sempre com o tenant', async () => {
    await expect(boardDeleteOperation(operation)).resolves.toBeNull();

    const args = { tenantId: 'tenant', boardId: 'board' };

    expect(queries.deleteBoardCards).toHaveBeenCalledWith(tx, args);
    expect(queries.deleteBoard).toHaveBeenCalledWith(tx, args);

    expect(queries.deleteBoardCards.mock.invocationCallOrder[0]).toBeLessThan(
      queries.deleteBoard.mock.invocationCallOrder[0],
    );
  });

  it('nega a lista de usuários da empresa ao operador', async () => {
    await expect(membersOperation(operation)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
    });

    expect(queries.listActiveUsers).not.toHaveBeenCalled();
  });

  it.each(['DONO', 'MASTER'])('entrega a lista da empresa a %s', async (role) => {
    operation.context.role = role;
    vi.mocked(queries.listActiveUsers).mockResolvedValue([{ id: 'u1', tenant_id: 'tenant' }]);

    await expect(membersOperation(operation)).resolves.toEqual([{ id: 'u1' }]);
    expect(queries.listActiveUsers).toHaveBeenCalledWith(tx, { tenantId: 'tenant' });
  });
});
