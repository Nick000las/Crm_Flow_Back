/* eslint-disable no-magic-numbers -- contagens, datas e status literais nos casos */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import * as queries from '../adapters/kanban.repository.js';
import {
  columnCreateOperation,
  columnDeleteOperation,
  columnReorderOperation,
  columnUpdateOperation,
} from './native-kanban-columns.service.js';

vi.mock('../adapters/kanban.repository.js', () => ({
  insertColumn: vi.fn(),
  updateColumn: vi.fn(),
  updateColumnOrder: vi.fn(),
  deleteColumn: vi.fn(),
}));

const CONFLITO = { statusCode: HTTP_STATUS.CONFLICT };
const tx = {};

describe('operações de coluna', () => {
  let operation;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(queries.insertColumn).mockResolvedValue([{ id: 'nova', tenant_id: 'tenant' }]);
    vi.mocked(queries.updateColumn).mockResolvedValue([{ id: 'c1', wip_limit: 2 }]);

    operation = {
      requireBoard: vi.fn(),
      requireColumn: vi.fn(),
      validateColumnRules: vi.fn(),
      tx,
      tenantId: 'tenant',
      id: 'board',
      column: { id: 'c1', board_id: 'board', wip_limit: 5, regras_fluxo: { exigirPrazo: true } },
      columns: [
        { id: 'c1', board_id: 'board' },
        { id: 'c2', board_id: 'board' },
        { id: 'x', board_id: 'outro' },
      ],
      allCards: [],
    };
  });

  it('cria no fim do quadro, com o tenant', async () => {
    operation.data = { nome: 'Revisão' };

    await expect(columnCreateOperation(operation)).resolves.toEqual({ id: 'nova' });

    expect(queries.insertColumn).toHaveBeenCalledWith(tx, {
      tenantId: 'tenant',
      boardId: 'board',
      name: 'Revisão',
      order: 2,
      wipLimit: null,
      rules: {},
    });
  });

  it.each([
    [undefined, 5],
    [null, null],
    [3, 3],
  ])('na edição, wipLimit %s grava %s', async (wipLimit, esperado) => {
    operation.id = 'c1';
    operation.data = { nome: 'N', wipLimit };

    await columnUpdateOperation(operation);

    expect(queries.updateColumn.mock.calls[0][1]).toMatchObject({
      tenantId: 'tenant',
      columnId: 'c1',
      wipLimit: esperado,
      rules: { exigirPrazo: true },
    });

    expect(operation.validateColumnRules).toHaveBeenCalledWith(undefined, 'board');
  });

  it.each([
    ['create', columnCreateOperation, queries.insertColumn],
    ['update', columnUpdateOperation, queries.updateColumn],
  ])('%s não grava com regra inválida', async (_, run, query) => {
    operation.data = { nome: 'N' };
    operation.validateColumnRules.mockRejectedValue(Object.assign(new Error(), CONFLITO));

    await expect(run(operation)).rejects.toMatchObject(CONFLITO);
    expect(query).not.toHaveBeenCalled();
  });

  it('reordena as colunas do quadro', async () => {
    operation.data = { ids: ['c2', 'c1'] };

    await expect(columnReorderOperation(operation)).resolves.toBeNull();

    expect(queries.updateColumnOrder.mock.calls.map(([, args]) => args)).toEqual([
      { order: 0, tenantId: 'tenant', columnId: 'c2' },
      { order: 1, tenantId: 'tenant', columnId: 'c1' },
    ]);
  });

  it.each([[['c1']], [['c1', 'c1']], [['c1', 'x']], [['c1', 'c2', 'x']]])(
    'recusa a lista %j',
    async (ids) => {
      operation.data = { ids };

      await expect(columnReorderOperation(operation)).rejects.toMatchObject(CONFLITO);
      expect(queries.updateColumnOrder).not.toHaveBeenCalled();
    },
  );

  it('não exclui coluna com cards, mesmo arquivados', async () => {
    operation.id = 'c1';
    operation.allCards = [{ coluna_id: 'c1', archived_at: 'ontem' }];

    await expect(columnDeleteOperation(operation)).rejects.toMatchObject(CONFLITO);
    expect(queries.deleteColumn).not.toHaveBeenCalled();
  });

  it('exclui coluna vazia', async () => {
    operation.id = 'c1';

    await expect(columnDeleteOperation(operation)).resolves.toBeNull();
    expect(queries.deleteColumn).toHaveBeenCalledWith(tx, { tenantId: 'tenant', columnId: 'c1' });
  });
});
