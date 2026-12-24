/* eslint-disable no-magic-numbers -- contagens, datas e status literais nos casos */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { listarCardsDoBoard, moverCardDeColuna } from './board.service.js';
import { buscarCardsPorBoard, moverCard } from './legacy-cards.service.js';

vi.mock('./legacy-cards.service.js', () => ({
  buscarCardsPorBoard: vi.fn(),
  moverCard: vi.fn(),
}));

const context = { tenantId: 'tenant', userId: 'user', role: 'OPERADOR' };

describe('board.service', () => {
  beforeEach(() => vi.resetAllMocks());

  it('lista os cards repassando o contexto autenticado', async () => {
    vi.mocked(buscarCardsPorBoard).mockResolvedValue([{ id: 'card' }]);

    await expect(listarCardsDoBoard(context, 'board')).resolves.toEqual([{ id: 'card' }]);
    expect(buscarCardsPorBoard).toHaveBeenCalledWith(context, 'board');
  });

  it('move o card sem devolver o registro', async () => {
    vi.mocked(moverCard).mockResolvedValue({ id: 'card' });

    await expect(moverCardDeColuna(context, 'card', 'coluna')).resolves.toBeUndefined();
    expect(moverCard).toHaveBeenCalledWith(context, 'card', 'coluna');
  });

  it('propaga a recusa da movimentação', async () => {
    vi.mocked(moverCard).mockRejectedValue(Object.assign(new Error(), { statusCode: 403 }));

    await expect(moverCardDeColuna(context, 'card', 'coluna')).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});
