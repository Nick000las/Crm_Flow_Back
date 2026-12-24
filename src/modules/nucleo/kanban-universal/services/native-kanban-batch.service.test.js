/* eslint-disable no-magic-numbers -- contagens, datas e status literais nos casos */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { cardBatchOperation } from './native-kanban-batch.service.js';
import { MAX_LABELS } from './native-kanban-state.service.js';

const UPDATED = '2026-01-01T00:00:00.000Z';
const CONFLITO = { statusCode: HTTP_STATUS.CONFLICT, code: ERROR_CODES.RESOURCE_CONFLICT };

const card = (id, extra = {}) => ({
  id,
  board_id: 'board',
  updated_at: new Date(UPDATED),
  ...extra,
});

describe('cardBatchOperation', () => {
  let operation;

  beforeEach(() => {
    operation = {
      requireBoard: vi.fn(),
      executar: vi.fn(),
      tenantId: 'tenant',
      id: 'board',
      context: { userId: 'user', role: 'DONO' },
      tx: {},
      notificacoes: [],
      cards: [card('a'), card('b')],
    };
  });

  const lote = (acao, extra = {}) => {
    operation.data = {
      acao,
      cards: operation.cards.map(({ id }) => ({ id, expectedUpdatedAt: UPDATED })),
      ...extra,
    };

    return cardBatchOperation(operation);
  };

  it.each([
    ['mover', { colunaId: 'coluna' }, 'card.move', { novaColunaId: 'coluna', novaOrdem: 2 }],
    ['arquivar', {}, 'card.archive', {}],
    ['atribuir', { responsavelId: 'u2' }, 'card.update', { responsavelId: 'u2' }],
  ])('%s cada card na mesma transação', async (acao, extra, action, payload) => {
    await expect(lote(acao, extra)).resolves.toEqual({ total: 2 });

    expect(operation.executar.mock.calls).toEqual(
      ['a', 'b'].map((id) => [
        'tenant',
        action,
        id,
        payload,
        operation.context,
        undefined,
        operation.tx,
        operation.notificacoes,
      ]),
    );
  });

  it('substitui a etiqueta de mesmo nome, sem diferenciar maiúsculas', async () => {
    operation.cards = [
      card('a', { dados_extras: { etiquetas: [{ nome: 'URGENTE' }, { nome: 'outra' }] } }),
    ];

    await lote('etiquetar', { etiqueta: { nome: 'urgente', cor: 'red' } });

    expect(operation.executar.mock.calls[0][3]).toEqual({
      dadosExtras: { etiquetas: [{ nome: 'outra' }, { nome: 'urgente', cor: 'red' }] },
    });
  });

  it('recusa quando um card já atingiu o limite de etiquetas', async () => {
    const etiquetas = Array.from({ length: MAX_LABELS }, (_, i) => ({ nome: `e${i}` }));

    operation.cards = [card('a', { dados_extras: { etiquetas } })];

    await expect(lote('etiquetar', { etiqueta: { nome: 'nova' } })).rejects.toMatchObject(CONFLITO);
    expect(operation.executar).not.toHaveBeenCalled();
  });

  it.each([
    ['de outro quadro', card('b', { board_id: 'outro' })],
    ['alterado por outra pessoa', card('b', { updated_at: new Date('2026-02-01') })],
  ])('não aplica nada se um card está %s', async (_, ruim) => {
    operation.cards = [card('a'), ruim];

    await expect(lote('arquivar')).rejects.toMatchObject(CONFLITO);
    expect(operation.executar).not.toHaveBeenCalled();
  });

  it('não aplica nada com card fora do snapshot', async () => {
    operation.data = { acao: 'arquivar', cards: [{ id: 'z', expectedUpdatedAt: UPDATED }] };

    await expect(cardBatchOperation(operation)).rejects.toMatchObject(CONFLITO);
    expect(operation.executar).not.toHaveBeenCalled();
  });

  it('exige o quadro antes de qualquer gravação', async () => {
    operation.requireBoard.mockImplementation(() => {
      throw new Error('sem quadro');
    });

    await expect(lote('arquivar')).rejects.toThrow('sem quadro');
    expect(operation.executar).not.toHaveBeenCalled();
  });
});
