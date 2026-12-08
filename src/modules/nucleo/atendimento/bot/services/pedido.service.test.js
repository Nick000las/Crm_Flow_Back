import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pedirRespostaDoBot } from './pedido.service.js';

const mocks = vi.hoisted(() => ({ featureAtiva: vi.fn(), enfileirarRodadaDoBot: vi.fn() }));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));

vi.mock('../../adapters/filas.repository.js', () => ({
  enfileirarRodadaDoBot: mocks.enfileirarRodadaDoBot,
}));

const PEDIDO = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  mensagemId: '00000000-0000-4000-8000-0000000000a1',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.enfileirarRodadaDoBot.mockResolvedValue(undefined);
});

describe('pedirRespostaDoBot', () => {
  it('com a flag de IA ligada, põe o job na fila', async () => {
    await expect(pedirRespostaDoBot(PEDIDO)).resolves.toBe(true);

    expect(mocks.featureAtiva).toHaveBeenCalledWith(PEDIDO.tenantId, 'atendimento.ia');
    expect(mocks.enfileirarRodadaDoBot).toHaveBeenCalledWith(PEDIDO);
  });

  it('depois da transcrição, o pedido leva a marca para ter outro jobId', async () => {
    await pedirRespostaDoBot({ ...PEDIDO, aposTranscricao: true });

    expect(mocks.enfileirarRodadaDoBot).toHaveBeenCalledWith({ ...PEDIDO, aposTranscricao: true });
  });

  it('flag desligada: não enfileira', async () => {
    mocks.featureAtiva.mockResolvedValue(false);

    await expect(pedirRespostaDoBot(PEDIDO)).resolves.toBe(false);
    expect(mocks.enfileirarRodadaDoBot).not.toHaveBeenCalled();
  });

  it('fila fora do ar: não lança, só log com ids', async () => {
    mocks.enfileirarRodadaDoBot.mockRejectedValue(new Error('redis fora'));

    await expect(pedirRespostaDoBot(PEDIDO)).resolves.toBe(false);
    expect(vi.mocked(console.warn).mock.calls[0][0]).toContain('fila_indisponivel');
  });
});
