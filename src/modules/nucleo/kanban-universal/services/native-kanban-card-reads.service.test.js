import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import * as queries from '../adapters/kanban.repository.js';
import {
  activityListOperation,
  archiveListOperation,
  cardGetOperation,
  cardListOperation,
} from './native-kanban-card-reads.service.js';

vi.mock('../adapters/kanban.repository.js', () => ({ listCardActivities: vi.fn() }));

const cards = [
  { id: 'a', board_id: 'board', tenant_id: 'tenant' },
  { id: 'b', board_id: 'board', tenant_id: 'tenant', archived_at: 'ontem' },
  { id: 'c', board_id: 'outro', archived_at: 'ontem' },
];

describe('leituras de card', () => {
  let operation;

  beforeEach(() => {
    vi.resetAllMocks();

    operation = {
      requireBoard: vi.fn(),
      requireCard: vi.fn(),
      withDependencies: vi.fn((card) => ({ id: card.id })),
      tx: {},
      tenantId: 'tenant',
      id: 'board',
      cards: cards.filter((card) => !card.archived_at),
      allCards: cards,
      card: cards[0],
    };
  });

  it('lista só os cards ativos do quadro, sem o tenant', async () => {
    await expect(cardListOperation(operation)).resolves.toEqual([{ id: 'a', boardId: 'board' }]);
  });

  it('o arquivo traz só os arquivados do quadro', async () => {
    await expect(archiveListOperation(operation)).resolves.toEqual([
      { id: 'b', boardId: 'board', archivedAt: 'ontem' },
    ]);
  });

  it('consulta o histórico com o tenant', async () => {
    operation.id = 'a';
    vi.mocked(queries.listCardActivities).mockResolvedValue([{ id: 'atividade' }]);

    await expect(activityListOperation(operation)).resolves.toEqual([{ id: 'atividade' }]);

    expect(queries.listCardActivities).toHaveBeenCalledWith(operation.tx, {
      tenantId: 'tenant',
      cardId: 'a',
    });
  });

  it('o card vem com as dependências resolvidas', async () => {
    await expect(cardGetOperation(operation)).resolves.toEqual({ id: 'a' });
    expect(operation.withDependencies).toHaveBeenCalledWith(cards[0]);
  });

  it.each([
    ['activity.list', activityListOperation, 'requireCard'],
    ['archive.list', archiveListOperation, 'requireBoard'],
    ['card.list', cardListOperation, 'requireBoard'],
    ['card.get', cardGetOperation, 'requireCard'],
  ])('%s recusa recurso inexistente', async (_, run, guarda) => {
    operation[guarda].mockImplementation(() => {
      throw Object.assign(new Error(), { statusCode: HTTP_STATUS.NOT_FOUND });
    });

    await expect(run(operation)).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
    expect(queries.listCardActivities).not.toHaveBeenCalled();
  });
});
