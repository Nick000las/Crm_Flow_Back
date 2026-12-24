import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  lerEventos,
  lerEventosPorIds,
  limparEventos,
  tenantsComEventos,
} from '../adapters/crm-outbox.repository.js';
import { agendarLimpezaDiariaDeEventos } from '../adapters/manutencao-queue.adapter.js';
import { agendarLimpezaDeEventos, fonteDeEventosDoCrm } from './eventos-fonte.service.js';

vi.mock('../adapters/crm-outbox.repository.js', () => ({
  lerEventos: vi.fn(),
  lerEventosPorIds: vi.fn(),
  limparEventos: vi.fn(),
  tenantsComEventos: vi.fn(),
}));

vi.mock('../adapters/manutencao-queue.adapter.js', () => ({
  agendarLimpezaDiariaDeEventos: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
});

describe('fonteDeEventosDoCrm', () => {
  it('expõe o contrato do core sobre o outbox e é imutável', () => {
    expect(fonteDeEventosDoCrm).toEqual({
      tenantsComEventos,
      ler: lerEventos,
      lerPorIds: lerEventosPorIds,
      limpar: limparEventos,
    });

    expect(Object.isFrozen(fonteDeEventosDoCrm)).toBe(true);
  });
});

describe('agendarLimpezaDeEventos', () => {
  it('agenda a limpeza diária na fila do Redis informado', async () => {
    agendarLimpezaDiariaDeEventos.mockResolvedValue('ok');

    await expect(agendarLimpezaDeEventos('redis://fila')).resolves.toBe('ok');
    expect(agendarLimpezaDiariaDeEventos).toHaveBeenCalledWith('redis://fila');
  });
});
