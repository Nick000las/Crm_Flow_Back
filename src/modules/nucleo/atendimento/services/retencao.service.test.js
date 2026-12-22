/* eslint-disable no-magic-numbers -- prazos, tetos e contagens dos casos de teste */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aplicarRetencao, LOTE_DA_RETENCAO } from './retencao.service.js';

const mocks = vi.hoisted(() => ({
  listarTenantsDoModulo: vi.fn(),
  excluirPorIds: vi.fn(),
  lerConfig: vi.fn(),
  registrarExecucao: vi.fn(),
  listarMidiasVencidas: vi.fn(),
  desligarMidias: vi.fn(),
  listarConversasVencidas: vi.fn(),
  anonimizarConversasVencidas: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({
  listarTenantsDoModulo: mocks.listarTenantsDoModulo,
}));

vi.mock('#core/armazenamento/armazenamento.js', () => ({ excluirPorIds: mocks.excluirPorIds }));

vi.mock('../adapters/retencao.repository.js', () => ({
  listarMidiasVencidas: mocks.listarMidiasVencidas,
  desligarMidias: mocks.desligarMidias,
  listarConversasVencidas: mocks.listarConversasVencidas,
  anonimizarConversasVencidas: mocks.anonimizarConversasVencidas,
}));

vi.mock('../expurgo/adapters/expurgo.repository.js', () => ({
  lerConfig: mocks.lerConfig,
  registrarExecucao: mocks.registrarExecucao,
}));

const TENANT_A = '00000000-0000-4000-8000-0000000000a1';
const TENANT_B = '00000000-0000-4000-8000-0000000000b1';
const AGORA = new Date('2026-11-30T12:00:00.000Z');
const PRAZOS = { mesesConversa: 12, mesesMidia: 6 };
const DUAS = 2;
const CINCO_MENSAGENS = 5;

/** @param {number} n */
const vencidas = (n) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, contatoId: `ct${i}` }));

describe('aplicarRetencao', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.listarTenantsDoModulo.mockResolvedValue([TENANT_A]);
    mocks.lerConfig.mockResolvedValue({ ligado: true, ...PRAZOS });
    mocks.listarMidiasVencidas.mockResolvedValue([]);
    mocks.listarConversasVencidas.mockResolvedValue([]);
  });

  afterEach(() => vi.restoreAllMocks());

  it.each([null, { ligado: false, ...PRAZOS }])(
    'desligado (%j): não lê nem limpa',
    async (config) => {
      mocks.lerConfig.mockResolvedValue(config);

      const relatorio = await aplicarRetencao({ agora: AGORA });

      expect(relatorio).toMatchObject({ tenants: 0, conversas: 0, falhas: [] });
      expect(mocks.listarMidiasVencidas).not.toHaveBeenCalled();
      expect(mocks.listarConversasVencidas).not.toHaveBeenCalled();
      expect(mocks.registrarExecucao).not.toHaveBeenCalled();
    },
  );

  it('apaga o arquivo antes de desligar a mídia, poupa o que não é apagável e soma tudo', async () => {
    const ordem = [];

    mocks.listarMidiasVencidas
      .mockResolvedValueOnce([
        { id: 'm1', arquivoId: 'f1', apagavel: true },
        { id: 'm2', arquivoId: 'catalogo', apagavel: false },
      ])
      .mockResolvedValueOnce([]);

    mocks.excluirPorIds.mockImplementation(async () => ordem.push('arquivo'));

    mocks.desligarMidias.mockImplementation(async () => {
      ordem.push('mensagem');

      return DUAS;
    });

    mocks.listarConversasVencidas.mockResolvedValueOnce(vencidas(DUAS)).mockResolvedValueOnce([]);

    mocks.anonimizarConversasVencidas.mockResolvedValue({
      conversas: DUAS,
      mensagens: CINCO_MENSAGENS,
      contatos: 1,
    });

    const contagens = { conversas: DUAS, mensagens: CINCO_MENSAGENS, midias: DUAS, contatos: 1 };

    expect(await aplicarRetencao({ agora: AGORA })).toEqual({
      tenants: 1,
      ...contagens,
      falhas: [],
    });

    expect(ordem).toEqual(['arquivo', 'mensagem']);
    expect(mocks.excluirPorIds).toHaveBeenCalledWith({ tenantId: TENANT_A, ids: ['f1'] });
    expect(mocks.desligarMidias).toHaveBeenCalledWith(TENANT_A, ['m1', 'm2']);

    expect(mocks.listarConversasVencidas).toHaveBeenCalledWith(TENANT_A, {
      agora: AGORA,
      ...PRAZOS,
      limite: LOTE_DA_RETENCAO,
    });

    expect(mocks.registrarExecucao).toHaveBeenCalledWith(TENANT_A, {
      ...PRAZOS,
      ...contagens,
      erroCodigo: null,
      iniciadaEm: expect.any(Date),
    });
  });

  it('não entra em laço se nada saiu', async () => {
    mocks.listarMidiasVencidas.mockResolvedValue([{ id: 'm', arquivoId: 'f', apagavel: false }]);
    mocks.desligarMidias.mockResolvedValue(0);
    mocks.listarConversasVencidas.mockResolvedValue(vencidas(1));

    mocks.anonimizarConversasVencidas.mockResolvedValue({
      conversas: 0,
      mensagens: 0,
      contatos: 0,
    });

    await aplicarRetencao({ agora: AGORA });

    expect(mocks.listarMidiasVencidas).toHaveBeenCalledTimes(1);
    expect(mocks.listarConversasVencidas).toHaveBeenCalledTimes(1);
    expect(mocks.excluirPorIds).not.toHaveBeenCalled();
  });

  it('falha no meio: registra o que já foi feito, não para os outros e o log leva só id e código', async () => {
    mocks.listarTenantsDoModulo.mockResolvedValue([TENANT_A, TENANT_B]);

    const erro = Object.assign(new Error('telefone 5511999999999 no texto'), { code: 'P2010' });

    mocks.listarMidiasVencidas
      .mockResolvedValueOnce([{ id: 'm1', arquivoId: 'f1', apagavel: true }])
      .mockResolvedValue([]);

    mocks.desligarMidias.mockResolvedValue(1);
    mocks.listarConversasVencidas.mockRejectedValueOnce(erro).mockResolvedValueOnce([]);

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio).toMatchObject({
      tenants: DUAS,
      midias: 1,
      falhas: [{ tenantId: TENANT_A, erro: 'Error/P2010' }],
    });

    expect(mocks.registrarExecucao).toHaveBeenCalledWith(
      TENANT_A,
      expect.objectContaining({ midias: 1, erroCodigo: 'Error/P2010' }),
    );

    expect(mocks.registrarExecucao).toHaveBeenCalledTimes(DUAS);

    const logado = JSON.stringify(console.error.mock.calls);

    expect(logado).toContain(TENANT_A);
    expect(logado).not.toContain('5511999999999');
  });
});
