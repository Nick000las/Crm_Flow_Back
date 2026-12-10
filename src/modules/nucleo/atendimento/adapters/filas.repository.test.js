/**
 * @file Produtor da fila de envio (S1-A03): chave do job pela mensagem, tentativas e espera do
 * worker; o BullMQ e o Redis são falsos.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FILA_DO_BOT } from '../bot/constants.js';
import { FILA_DE_ENVIO } from '../envio/constants.js';
import { encerrarFilas, enfileirarEnvio, enfileirarRodadaDoBot } from './filas.repository.js';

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

describe('enfileirarRodadaDoBot', () => {
  it('o pedido pós-transcrição tem jobId próprio: o job da entrada, já concluído, não o barra', async () => {
    mocks.add.mockClear();

    await enfileirarRodadaDoBot({ tenantId: TENANT, mensagemId: MENSAGEM });
    await enfileirarRodadaDoBot({ tenantId: TENANT, mensagemId: MENSAGEM, aposTranscricao: true });

    const [entrada, transcrita] = mocks.add.mock.calls;

    expect(entrada[2].jobId).toBe(`bot_${TENANT}_${MENSAGEM}`);
    expect(transcrita[2].jobId).toBe(`bot_${TENANT}_${MENSAGEM}_transcricao`);
    expect(transcrita[1]).toEqual({ tenantId: TENANT, mensagemId: MENSAGEM });
    expect(transcrita[2].delay).toBe(FILA_DO_BOT.ESPERA_PARA_AGRUPAR_MS);
  });

  it('S1-C02: a espera do tenant vira o atraso do job; sem ela, o padrão', async () => {
    const ESPERA_MS = 20_000;

    mocks.add.mockClear();

    await enfileirarRodadaDoBot({ tenantId: TENANT, mensagemId: MENSAGEM, esperaMs: ESPERA_MS });
    await enfileirarRodadaDoBot({ tenantId: TENANT, mensagemId: MENSAGEM });

    const [configurada, padrao] = mocks.add.mock.calls;

    expect(configurada[2].delay).toBe(ESPERA_MS);
    expect(configurada[1]).toEqual({ tenantId: TENANT, mensagemId: MENSAGEM });
    expect(padrao[2].delay).toBe(FILA_DO_BOT.ESPERA_PARA_AGRUPAR_MS);
  });

  it('R-27: a rodada adiada tem jobId próprio por adiamento e leva o número no job', async () => {
    const INTERVALO_MS = 5_000;
    const SEGUNDO = 2;

    mocks.add.mockClear();

    await enfileirarRodadaDoBot({
      tenantId: TENANT,
      mensagemId: MENSAGEM,
      esperaMs: INTERVALO_MS,
      adiamento: 1,
    });

    await enfileirarRodadaDoBot({ tenantId: TENANT, mensagemId: MENSAGEM, adiamento: SEGUNDO });

    const [primeiro, segundo] = mocks.add.mock.calls;

    expect(primeiro[2].jobId).toBe(`bot_${TENANT}_${MENSAGEM}_aguarda_1`);
    expect(primeiro[1]).toEqual({ tenantId: TENANT, mensagemId: MENSAGEM, adiamento: 1 });
    expect(primeiro[2].delay).toBe(INTERVALO_MS);
    expect(segundo[2].jobId).toBe(`bot_${TENANT}_${MENSAGEM}_aguarda_2`);
    expect(segundo[2].jobId).not.toContain(':');
  });
});
