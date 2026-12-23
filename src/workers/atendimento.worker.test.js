/**
 * @file Encerramento do worker do atendimento: no SIGTERM, toda conexão Redis criada por ele é
 * desligada (o BullMQ não fecha conexão recebida pronta, e o processo ficava de pé).
 */
import process from 'node:process';

import { afterAll, describe, expect, it, vi } from 'vitest';

const conexoes = vi.hoisted(() => []);
const workers = vi.hoisted(() => []);

vi.mock('bullmq', () => ({
  Queue: class {},
  Worker: class {
    on = vi.fn();
    close = vi.fn(async () => {});

    constructor() {
      workers.push(this);
    }
  },
  UnrecoverableError: class extends Error {},
  DelayedError: class extends Error {},
}));

vi.mock('#core/queue/connection.js', () => ({
  criarConexaoRedis: () => {
    const conexao = { on: vi.fn(), disconnect: vi.fn() };

    conexoes.push(conexao);

    return conexao;
  },
}));

vi.mock('#core/config/env.js', async (original) => ({
  ...(await original()),
  loadEnv: () => ({ REDIS_URL: 'redis://teste' }),
}));

// Nada de banco: as rodadas de partida falham aqui dentro e só viram log.
vi.mock('#core/db/tenantClient.js', () => ({
  getTenantClient: vi.fn(async () => {
    throw new Error('sem banco no teste');
  }),
  getAdminClient: vi.fn(() => {
    throw new Error('sem banco no teste');
  }),
  disconnectDatabase: vi.fn(async () => {}),
}));

vi.mock('#api/modules.js', () => ({ MODULES: [] }));

vi.mock('#core/registry/modules.js', async (original) => ({
  ...(await original()),
  registrarModulos: vi.fn(),
}));

afterAll(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('worker do atendimento', () => {
  it('no SIGTERM fecha os workers e desliga todas as conexões que criou', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const sinais = new Map();

    vi.spyOn(process, 'once').mockImplementation((sinal, tratar) => {
      sinais.set(sinal, tratar);

      return process;
    });

    await import('./atendimento.worker.js');
    await vi.waitFor(() => expect(sinais.has('SIGTERM')).toBe(true));

    sinais.get('SIGTERM')();

    const { disconnectDatabase } = await import('#core/db/tenantClient.js');

    await vi.waitFor(() => expect(disconnectDatabase).toHaveBeenCalled());

    expect(conexoes).toHaveLength(workers.length + 1);
    workers.forEach((worker) => expect(worker.close).toHaveBeenCalled());
    conexoes.forEach((conexao) => expect(conexao.disconnect).toHaveBeenCalled());
  });
});
