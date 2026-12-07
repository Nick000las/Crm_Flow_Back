/**
 * @file Produtor da fila de envio (S1-A03): chave do job pela mensagem, tentativas e espera do
 * worker; o BullMQ e o Redis são falsos.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FILA_DE_ENVIO } from '../envio/constants.js';
import { encerrarFilas, enfileirarEnvio } from './filas.repository.js';

const mocks = vi.hoisted(() => ({ add: vi.fn(async () => ({})), nomes: [] }));

vi.mock('#core/queue/connection.js', () => ({ criarConexaoRedis: () => ({}) }));

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(nome) {
      mocks.nomes.push(nome);
    }

    on() {}

    add(...args) {
      return mocks.add(...args);
    }

    async close() {}
  },
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';

afterEach(async () => {
  await encerrarFilas();
});

describe('enfileirarEnvio', () => {
  it('um job por mensagem: só { tenantId, mensagemId }, jobId envio_<mensagemId>, sem ":"', async () => {
    await enfileirarEnvio({ tenantId: TENANT, mensagemId: MENSAGEM });

    expect(mocks.nomes).toContain(FILA_DE_ENVIO.NOME);

    const [nome, dados, opcoes] = mocks.add.mock.calls[0];

    expect(nome).toBe(FILA_DE_ENVIO.JOB);
    expect(dados).toEqual({ tenantId: TENANT, mensagemId: MENSAGEM });

    expect(opcoes).toMatchObject({
      jobId: `envio_${MENSAGEM}`,
      attempts: FILA_DE_ENVIO.TENTATIVAS,
      backoff: { type: FILA_DE_ENVIO.TIPO_DA_ESPERA },
    });

    expect(opcoes.jobId).not.toContain(':');
  });
});
