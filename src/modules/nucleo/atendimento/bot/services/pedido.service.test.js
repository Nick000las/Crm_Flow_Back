import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ESPERA_DA_TRANSCRICAO } from '../constants.js';
import { adiarRespostaDoBot, pedirRespostaDoBot } from './pedido.service.js';

const mocks = vi.hoisted(() => ({
  featureAtiva: vi.fn(),
  enfileirarRodadaDoBot: vi.fn(),
  esperaParaAgruparMs: vi.fn(),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));

vi.mock('../../adapters/filas.repository.js', () => ({
  enfileirarRodadaDoBot: mocks.enfileirarRodadaDoBot,
}));

vi.mock('../../configuracao/services/espera.service.js', () => ({
  esperaParaAgruparMs: mocks.esperaParaAgruparMs,
}));

const ESPERA_DO_TENANT_MS = 15_000;
const ADIAMENTO = 2;

const PEDIDO = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  mensagemId: '00000000-0000-4000-8000-0000000000a1',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.enfileirarRodadaDoBot.mockResolvedValue(undefined);
  mocks.esperaParaAgruparMs.mockResolvedValue(ESPERA_DO_TENANT_MS);
});

describe('pedirRespostaDoBot', () => {
  it('com a flag de IA ligada, põe o job na fila', async () => {
    await expect(pedirRespostaDoBot(PEDIDO)).resolves.toBe(true);

    expect(mocks.featureAtiva).toHaveBeenCalledWith(PEDIDO.tenantId, 'atendimento.ia');

    expect(mocks.enfileirarRodadaDoBot).toHaveBeenCalledWith({
      ...PEDIDO,
      esperaMs: ESPERA_DO_TENANT_MS,
    });
  });

  it('S1-C02: a espera é a configurada no tenant', async () => {
    await pedirRespostaDoBot(PEDIDO);

    expect(mocks.esperaParaAgruparMs).toHaveBeenCalledWith(PEDIDO.tenantId);
    expect(mocks.enfileirarRodadaDoBot.mock.calls[0][0].esperaMs).toBe(ESPERA_DO_TENANT_MS);
  });

  it('depois da transcrição, o pedido leva a marca para ter outro jobId', async () => {
    await pedirRespostaDoBot({ ...PEDIDO, aposTranscricao: true });

    expect(mocks.enfileirarRodadaDoBot).toHaveBeenCalledWith({
      ...PEDIDO,
      aposTranscricao: true,
      esperaMs: ESPERA_DO_TENANT_MS,
    });
  });

  it('flag desligada: não enfileira', async () => {
    mocks.featureAtiva.mockResolvedValue(false);

    await expect(pedirRespostaDoBot(PEDIDO)).resolves.toBe(false);
    expect(mocks.enfileirarRodadaDoBot).not.toHaveBeenCalled();
    expect(mocks.esperaParaAgruparMs).not.toHaveBeenCalled();
  });

  it('fila fora do ar: não lança, só log com ids', async () => {
    mocks.enfileirarRodadaDoBot.mockRejectedValue(new Error('redis fora'));

    await expect(pedirRespostaDoBot(PEDIDO)).resolves.toBe(false);
    expect(vi.mocked(console.warn).mock.calls[0][0]).toContain('fila_indisponivel');
  });
});

describe('adiarRespostaDoBot (R-27)', () => {
  it('põe a rodada de novo na fila, depois do intervalo, com o número do adiamento', async () => {
    await expect(adiarRespostaDoBot({ ...PEDIDO, adiamento: ADIAMENTO })).resolves.toBe(true);

    expect(mocks.enfileirarRodadaDoBot).toHaveBeenCalledWith({
      ...PEDIDO,
      esperaMs: ESPERA_DA_TRANSCRICAO.INTERVALO_MS,
      adiamento: ADIAMENTO,
    });
  });

  it('fila fora do ar: não lança, devolve false e só loga ids', async () => {
    mocks.enfileirarRodadaDoBot.mockRejectedValue(new Error('redis fora'));

    await expect(adiarRespostaDoBot({ ...PEDIDO, adiamento: 1 })).resolves.toBe(false);
    expect(vi.mocked(console.warn).mock.calls[0][0]).toContain('fila_indisponivel');
  });
});
