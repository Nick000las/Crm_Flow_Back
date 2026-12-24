/* eslint-disable no-magic-numbers -- contagens, datas e status literais nos casos */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import * as queries from '../adapters/kanban.repository.js';
import { metricsGetOperation, reportGetOperation } from './native-kanban-reports.service.js';

vi.mock('../adapters/kanban.repository.js', () => ({
  listCardCompletions: vi.fn(),
  reportStageDurations: vi.fn(),
}));

describe('métricas e relatório', () => {
  let operation;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-31T00:00:00Z'));
    vi.mocked(queries.listCardCompletions).mockResolvedValue([]);

    operation = {
      requireBoard: vi.fn(),
      tx: {},
      tenantId: 'tenant',
      id: 'board',
      cards: [],
      allCards: [],
      columns: [{ id: 'c1', nome: 'A fazer', wip_limit: 3 }],
    };
  });

  afterEach(() => vi.useRealTimers());

  it('quadro vazio devolve zeros, sem divisão por zero', async () => {
    await expect(metricsGetOperation(operation)).resolves.toEqual({
      abertos: 0,
      bloqueados: 0,
      concluidos: 0,
      concluidos30Dias: 0,
      tempoMedioConclusaoHoras: 0,
      etapas: [{ id: 'c1', nome: 'A fazer', abertos: 0, wipLimit: 3, idadeMediaHoras: 0 }],
    });

    expect(queries.listCardCompletions).toHaveBeenCalledWith(operation.tx, {
      tenantId: 'tenant',
      boardId: 'board',
    });
  });

  it('ignora modelos e concluídos e conta bloqueios e dependências pendentes', async () => {
    const created_at = '2026-03-30T00:00:00Z';

    operation.cards = [
      { id: 'a', coluna_id: 'c1', created_at, dados_extras: { bloqueio: 'x' } },
      { id: 'b', coluna_id: 'c1', created_at, dados_extras: { dependencias: ['a'] } },
      { id: 'c', coluna_id: 'c1', created_at, dados_extras: { dependencias: ['feito'] } },
      { id: 'm', coluna_id: 'c1', created_at, dados_extras: { modelo: true } },
      { id: 'feito', coluna_id: 'c1', created_at, dados_extras: { prazoConcluido: true } },
    ];

    operation.allCards = operation.cards;

    const result = await metricsGetOperation(operation);

    expect(result).toMatchObject({ abertos: 3, bloqueados: 2 });
    expect(result.etapas[0]).toMatchObject({ abertos: 3, idadeMediaHoras: 24 });
  });

  it('separa as conclusões dos últimos 30 dias e calcula o tempo médio', async () => {
    vi.mocked(queries.listCardCompletions).mockResolvedValue([
      { created_at: '2026-03-30T00:00:00Z', completed_at: '2026-03-30T10:00:00Z' },
      { created_at: '2026-01-01T00:00:00Z', completed_at: '2026-01-01T20:00:00Z' },
    ]);

    await expect(metricsGetOperation(operation)).resolves.toMatchObject({
      concluidos: 2,
      concluidos30Dias: 1,
      tempoMedioConclusaoHoras: 15,
    });
  });

  it('o relatório consulta com o tenant', async () => {
    vi.mocked(queries.reportStageDurations).mockResolvedValue([{ id: 'linha' }]);

    await expect(reportGetOperation(operation)).resolves.toEqual([{ id: 'linha' }]);

    expect(queries.reportStageDurations).toHaveBeenCalledWith(operation.tx, {
      tenantId: 'tenant',
      boardId: 'board',
    });
  });

  it.each([metricsGetOperation, reportGetOperation])(
    'recusa quadro inexistente sem consultar (%o)',
    async (run) => {
      operation.requireBoard.mockImplementation(() => {
        throw Object.assign(new Error(), { statusCode: HTTP_STATUS.NOT_FOUND });
      });

      await expect(run(operation)).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
      expect(queries.listCardCompletions).not.toHaveBeenCalled();
      expect(queries.reportStageDurations).not.toHaveBeenCalled();
    },
  );
});
