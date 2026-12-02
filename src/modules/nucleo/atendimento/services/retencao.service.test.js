import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  aplicarRetencao,
  LOTE_DA_RETENCAO,
  PRAZO_PADRAO_MESES,
  prazoEmMeses,
} from './retencao.service.js';

const mocks = vi.hoisted(() => ({
  listarTenantsDoModulo: vi.fn(),
  excluirPorIds: vi.fn(),
  buscarPrazoDeRetencao: vi.fn(),
  listarConversasVencidas: vi.fn(),
  listarArquivosDasConversas: vi.fn(),
  excluirConversas: vi.fn(),
  excluirContatosSemConversa: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({
  listarTenantsDoModulo: mocks.listarTenantsDoModulo,
}));

vi.mock('#core/armazenamento/armazenamento.js', () => ({ excluirPorIds: mocks.excluirPorIds }));

vi.mock('../adapters/retencao.repository.js', () => ({
  buscarPrazoDeRetencao: mocks.buscarPrazoDeRetencao,
  listarConversasVencidas: mocks.listarConversasVencidas,
  listarArquivosDasConversas: mocks.listarArquivosDasConversas,
  excluirConversas: mocks.excluirConversas,
  excluirContatosSemConversa: mocks.excluirContatosSemConversa,
}));

const TENANT_A = '00000000-0000-4000-8000-0000000000a1';
const TENANT_B = '00000000-0000-4000-8000-0000000000b1';
const AGORA = new Date('2026-11-30T12:00:00.000Z');
const SEIS_MESES = 6;
const DUAS_CHAMADAS = 2;
const PRAZO_ESPERADO = 18;
const NEGATIVO = -3;
const FRACIONADO = 1.5;
const DUAS_CONVERSAS = 2;
const CINCO_MENSAGENS = 5;

/** @param {number} n */
const vencidas = (n) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, contatoId: `ct${i}` }));

describe('prazoEmMeses', () => {
  it('vazio, zero, negativo e fracionado caem no padrão de 18 meses', () => {
    expect(PRAZO_PADRAO_MESES).toBe(PRAZO_ESPERADO);

    for (const invalido of [null, 0, NEGATIVO, FRACIONADO, Number.NaN]) {
      expect(prazoEmMeses(invalido)).toBe(PRAZO_PADRAO_MESES);
    }

    expect(prazoEmMeses(SEIS_MESES)).toBe(SEIS_MESES);
  });
});

describe('aplicarRetencao', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.listarTenantsDoModulo.mockResolvedValue([TENANT_A]);
    mocks.buscarPrazoDeRetencao.mockResolvedValue(null);
    mocks.listarArquivosDasConversas.mockResolvedValue([]);
    mocks.excluirContatosSemConversa.mockResolvedValue(0);
  });

  afterEach(() => vi.restoreAllMocks());

  it('usa o prazo do tenant, ou 18 se vazio, e soma as contagens', async () => {
    mocks.buscarPrazoDeRetencao.mockResolvedValueOnce(SEIS_MESES);

    mocks.listarConversasVencidas
      .mockResolvedValueOnce(vencidas(DUAS_CONVERSAS))
      .mockResolvedValueOnce([]);

    mocks.listarArquivosDasConversas.mockResolvedValue(['f1']);
    mocks.excluirPorIds.mockResolvedValue({ excluidos: 1, pendentes: 0, naoEncontrados: 0 });

    mocks.excluirConversas.mockResolvedValue({
      conversas: DUAS_CONVERSAS,
      mensagens: CINCO_MENSAGENS,
    });

    mocks.excluirContatosSemConversa.mockResolvedValue(1);

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(mocks.listarConversasVencidas).toHaveBeenCalledWith(TENANT_A, {
      agora: AGORA,
      meses: SEIS_MESES,
      limite: LOTE_DA_RETENCAO,
    });

    expect(mocks.excluirPorIds).toHaveBeenCalledWith({ tenantId: TENANT_A, ids: ['f1'] });

    expect(relatorio).toEqual({
      tenants: 1,
      conversas: DUAS_CONVERSAS,
      mensagens: CINCO_MENSAGENS,
      midias: 1,
      contatos: 1,
      falhas: [],
    });

    mocks.buscarPrazoDeRetencao.mockResolvedValueOnce(null);
    mocks.listarConversasVencidas.mockResolvedValueOnce([]);
    await aplicarRetencao({ agora: AGORA });

    expect(mocks.listarConversasVencidas).toHaveBeenLastCalledWith(
      TENANT_A,
      expect.objectContaining({ meses: PRAZO_PADRAO_MESES }),
    );
  });

  it('a mídia sai antes de a conversa ser excluída; sem mídia, o core nem é chamado', async () => {
    const ordem = [];

    mocks.listarConversasVencidas.mockResolvedValueOnce(vencidas(1)).mockResolvedValueOnce([]);
    mocks.listarArquivosDasConversas.mockResolvedValueOnce(['f1']);

    mocks.excluirPorIds.mockImplementation(async () => {
      ordem.push('midia');

      return { excluidos: 1, pendentes: 0, naoEncontrados: 0 };
    });

    mocks.excluirConversas.mockImplementation(async () => {
      ordem.push('conversa');

      return { conversas: 1, mensagens: 1 };
    });

    await aplicarRetencao({ agora: AGORA });
    expect(ordem).toEqual(['midia', 'conversa']);

    mocks.excluirPorIds.mockClear();
    mocks.listarConversasVencidas.mockResolvedValueOnce(vencidas(1)).mockResolvedValueOnce([]);
    mocks.listarArquivosDasConversas.mockResolvedValueOnce([]);
    await aplicarRetencao({ agora: AGORA });
    expect(mocks.excluirPorIds).not.toHaveBeenCalled();
  });

  it('repete em lotes até acabar', async () => {
    mocks.listarConversasVencidas
      .mockResolvedValueOnce(vencidas(LOTE_DA_RETENCAO))
      .mockResolvedValueOnce(vencidas(1))
      .mockResolvedValueOnce([]);

    mocks.excluirConversas
      .mockResolvedValueOnce({ conversas: LOTE_DA_RETENCAO, mensagens: 0 })
      .mockResolvedValueOnce({ conversas: 1, mensagens: 0 });

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.conversas).toBe(LOTE_DA_RETENCAO + 1);
    expect(mocks.listarConversasVencidas).toHaveBeenCalledTimes(DUAS_CHAMADAS + 1);
  });

  it('não entra em laço se nenhuma conversa saiu', async () => {
    mocks.listarConversasVencidas.mockResolvedValue(vencidas(1));
    mocks.excluirConversas.mockResolvedValue({ conversas: 0, mensagens: 0 });

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(mocks.listarConversasVencidas).toHaveBeenCalledTimes(1);
    expect(relatorio.conversas).toBe(0);
  });

  it('falha de um tenant não para os outros e o log leva só id e código', async () => {
    mocks.listarTenantsDoModulo.mockResolvedValue([TENANT_A, TENANT_B]);

    const erro = Object.assign(new Error('telefone 5511999999999 no texto'), { code: 'P2010' });

    mocks.listarConversasVencidas.mockRejectedValueOnce(erro).mockResolvedValueOnce([]);

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.falhas).toEqual([{ tenantId: TENANT_A, erro: 'Error/P2010' }]);
    expect(mocks.listarConversasVencidas).toHaveBeenCalledTimes(DUAS_CHAMADAS);

    const logado = JSON.stringify(console.error.mock.calls);

    expect(logado).toContain(TENANT_A);
    expect(logado).not.toContain('5511999999999');
  });
});
