import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buscarCardsPorBoard, moverCard } from './legacy-cards.service.js';
import { executar } from './native-kanban.service.js';

vi.mock('./native-kanban.service.js', () => ({ executar: vi.fn() }));

const context = { tenantId: 'tenant', userId: 'user', role: 'OPERADOR' };

describe('legacy-cards.service', () => {
  beforeEach(() => vi.resetAllMocks());

  it('move pela ação validada, no tenant e com a identidade do contexto', async () => {
    await moverCard(context, 'card', 'coluna');

    expect(executar).toHaveBeenCalledWith(
      'tenant',
      'card.move',
      'card',
      { novaColunaId: 'coluna', novaOrdem: 0 },
      context,
    );
  });

  it('lista pela ação validada', async () => {
    vi.mocked(executar).mockResolvedValue([{ id: 'card' }]);

    await expect(buscarCardsPorBoard(context, 'board')).resolves.toEqual([{ id: 'card' }]);
    expect(executar).toHaveBeenCalledWith('tenant', 'card.list', 'board', {}, context);
  });
});
