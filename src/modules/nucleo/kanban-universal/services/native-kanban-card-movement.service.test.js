/* eslint-disable no-magic-numbers -- contagens, datas e status literais nos casos */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import * as queries from '../adapters/kanban.repository.js';
import { listarParticipantes } from './board-members.service.js';
import {
  cardArchiveOperation,
  cardDeleteOperation,
  cardMoveOperation,
} from './native-kanban-card-movement.service.js';

vi.mock('../adapters/kanban.repository.js', () => ({
  updateCardArchive: vi.fn(),
  findCompanyTimezone: vi.fn(),
  insertCompletionActivity: vi.fn(),
  updateAutomatedCard: vi.fn(),
  insertAutomatedTask: vi.fn(),
  insertMoveActivity: vi.fn(),
  findCard: vi.fn(),
  deleteCard: vi.fn(),
}));

vi.mock('./board-members.service.js', () => ({ listarParticipantes: vi.fn() }));

vi.mock('./kanban-notifications.service.js', () => ({
  montarNotificacoesMovimentacaoCard: vi.fn(() => []),
}));

const tx = {};
const UPDATED = '2026-01-01T00:00:00.000Z';
const CONFLITO = { statusCode: HTTP_STATUS.CONFLICT };

describe('movimentação, arquivo e exclusão de card', () => {
  let operation;
  let destino;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(queries.findCard).mockResolvedValue([{ id: 'card', tenant_id: 'tenant' }]);
    vi.mocked(queries.updateCardArchive).mockResolvedValue([{ id: 'card' }]);
    vi.mocked(listarParticipantes).mockResolvedValue([]);

    const card = {
      id: 'card',
      board_id: 'board',
      coluna_id: 'a',
      titulo: 'Card',
      responsavel_id: 'resp',
      updated_at: new Date(UPDATED),
      dados_extras: {},
    };

    destino = { id: 'b', board_id: 'board' };

    operation = {
      requireCard: vi.fn(),
      validColumn: vi.fn(() => destino),
      validateDetails: vi.fn(),
      reorder: vi.fn(),
      repeatCard: vi.fn(),
      tx,
      tenantId: 'tenant',
      id: 'card',
      context: { userId: 'user', role: 'OPERADOR' },
      card,
      cards: [card, { id: 'o', coluna_id: 'a' }, { id: 'd', coluna_id: 'b' }],
      allCards: [card],
      data: { novaColunaId: 'b', novaOrdem: 99 },
    };
  });

  afterEach(() => vi.useRealTimers());

  it.each([
    ['card.archive', true],
    ['card.restore', false],
  ])('%s grava com o tenant e reordena os demais', async (action, arquivado) => {
    operation.action = action;
    operation.data = {};

    await cardArchiveOperation(operation);

    const [[, args]] = queries.updateCardArchive.mock.calls;

    expect(args).toMatchObject({ tenantId: 'tenant', cardId: 'card', order: 1 });
    expect(args.archivedAt instanceof Date).toBe(arquivado);
    expect(operation.reorder).toHaveBeenCalledWith([{ id: 'o', coluna_id: 'a' }], 'a');
  });

  it('não arquiva card alterado por outra pessoa', async () => {
    operation.data = { expectedUpdatedAt: '2025-01-01T00:00:00.000Z' };

    await expect(cardArchiveOperation(operation)).rejects.toMatchObject(CONFLITO);
    expect(queries.updateCardArchive).not.toHaveBeenCalled();
  });

  it('reordena origem e destino, limitando a posição ao tamanho da coluna', async () => {
    const result = await cardMoveOperation(operation);

    expect(
      operation.reorder.mock.calls.map(([items, col]) => [items.map((c) => c.id), col]),
    ).toEqual([
      [['o'], 'a'],
      [['d', 'card'], 'b'],
    ]);

    expect(result).toEqual({ id: 'card', conflito: false });
    expect(queries.insertMoveActivity).not.toHaveBeenCalled();
    expect(queries.updateAutomatedCard).not.toHaveBeenCalled();
    expect(queries.findCard).toHaveBeenCalledWith(tx, { tenantId: 'tenant', cardId: 'card' });
  });

  it('não move card que descumpre a regra da etapa', async () => {
    destino.regras_fluxo = { exigirPrazo: true };

    await expect(cardMoveOperation(operation)).rejects.toMatchObject(CONFLITO);
    expect(operation.reorder).not.toHaveBeenCalled();
  });

  it('automação conclui, repete e usa a data do fuso da empresa', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-10T02:00:00Z'));
    vi.mocked(queries.findCompanyTimezone).mockResolvedValue({ fusoHorario: 'America/Sao_Paulo' });
    destino.regras_fluxo = { automacao: { concluir: true, prazoDias: 1, tarefa: 'Retornar' } };

    await cardMoveOperation(operation);

    expect(queries.findCompanyTimezone).toHaveBeenCalledWith('tenant');
    expect(queries.insertCompletionActivity).toHaveBeenCalledTimes(1);
    expect(operation.repeatCard).toHaveBeenCalled();

    expect(queries.updateAutomatedCard.mock.calls[0][1]).toMatchObject({
      tenantId: 'tenant',
      details: { prazo: '2026-03-10', prazoConcluido: true },
    });

    expect(queries.insertAutomatedTask.mock.calls[0][1]).toMatchObject({
      tenantId: 'tenant',
      boardId: 'board',
      columnId: 'b',
      title: 'Retornar',
    });
  });

  it.each([
    [[{ id: 'resp', ativo: true }], 'resp'],
    [[{ id: 'auto', ativo: false }], null],
  ])('responsável automático fora da equipe não é atribuído (%j)', async (equipe, esperado) => {
    vi.mocked(listarParticipantes).mockResolvedValue(equipe);
    destino.regras_fluxo = { automacao: { responsavelId: 'auto' } };

    await cardMoveOperation(operation);

    expect(queries.updateAutomatedCard.mock.calls[0][1].assignee).toBe(esperado);
  });

  it('na mesma coluna só registra a atividade e sinaliza conflito de versão', async () => {
    operation.data = {
      novaColunaId: 'a',
      novaOrdem: 0,
      expectedUpdatedAt: '2025-01-01T00:00:00.000Z',
    };

    destino = { id: 'a', regras_fluxo: { exigirPrazo: true, automacao: { concluir: true } } };

    await expect(cardMoveOperation(operation)).resolves.toMatchObject({ conflito: true });

    expect(queries.insertMoveActivity).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ tenantId: 'tenant', actorId: 'user' }),
    );

    expect(queries.updateAutomatedCard).not.toHaveBeenCalled();
    expect(operation.reorder).toHaveBeenCalledTimes(1);
  });

  it('não exclui card do qual outro depende', async () => {
    operation.allCards.push({ id: 'z', dados_extras: { dependencias: ['card'] } });

    await expect(cardDeleteOperation(operation)).rejects.toMatchObject(CONFLITO);
    expect(queries.deleteCard).not.toHaveBeenCalled();
  });

  it('exclui com o tenant e fecha o buraco na coluna', async () => {
    await expect(cardDeleteOperation(operation)).resolves.toBeNull();
    expect(queries.deleteCard).toHaveBeenCalledWith(tx, { tenantId: 'tenant', cardId: 'card' });
    expect(operation.reorder).toHaveBeenCalledWith([{ id: 'o', coluna_id: 'a' }], 'a');
  });
});
