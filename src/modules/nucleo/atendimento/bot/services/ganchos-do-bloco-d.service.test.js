/**
 * @file Os pontos de chamada do orquestrador para o transbordo e o rascunho do modo sombra: o que
 * cada gancho delega e quando não faz nada.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  detectarTransbordo,
  registrarTransbordo,
} from '#modules/nucleo/atendimento/transbordo/services/transbordo.service.js';

import {
  guardarRascunho,
  obsoletarRascunhos,
  pedirTransbordo,
  transbordoAntesDaIA,
} from './ganchos-do-bloco-d.service.js';
import { guardarRascunhoDaRodada, obsoletarRascunhosSuperados } from './rascunhos.service.js';

vi.mock('#modules/nucleo/atendimento/transbordo/services/transbordo.service.js', () => ({
  detectarTransbordo: vi.fn(),
  registrarTransbordo: vi.fn(),
}));

vi.mock('./rascunhos.service.js', () => ({
  guardarRascunhoDaRodada: vi.fn(),
  obsoletarRascunhosSuperados: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const RODADA = { tenantId: TENANT, conversaId: 'conversa', rodadaId: 'rodada' };

beforeEach(() => {
  vi.resetAllMocks();
});

describe('pedirTransbordo', () => {
  it('registra com o motivo, e o termo nulo quando não há', async () => {
    await pedirTransbordo({ ...RODADA, motivo: 'pedido_de_humano' });

    expect(registrarTransbordo).toHaveBeenCalledWith({
      ...RODADA,
      motivo: 'pedido_de_humano',
      termo: null,
    });
  });
});

describe('guardarRascunho', () => {
  it('guarda o rascunho da rodada', async () => {
    await guardarRascunho(RODADA);

    expect(guardarRascunhoDaRodada).toHaveBeenCalledWith(RODADA);
  });
});

describe('obsoletarRascunhos', () => {
  it('mensagem do cliente torna obsoleto o rascunho da conversa', async () => {
    await obsoletarRascunhos(TENANT, {
      mensagem: { direcao: 'entrada' },
      conversa: { id: 'conversa' },
    });

    expect(obsoletarRascunhosSuperados).toHaveBeenCalledWith(TENANT, 'conversa');
  });

  it('mensagem de saída não mexe no rascunho', async () => {
    await obsoletarRascunhos(TENANT, {
      mensagem: { direcao: 'saida' },
      conversa: { id: 'conversa' },
    });

    expect(obsoletarRascunhosSuperados).not.toHaveBeenCalled();
  });
});

describe('transbordoAntesDaIA', () => {
  it('sem gatilho: nulo, a rodada consulta a IA', async () => {
    vi.mocked(detectarTransbordo).mockResolvedValue(null);

    await expect(transbordoAntesDaIA(TENANT, 'oi')).resolves.toBeNull();
    expect(detectarTransbordo).toHaveBeenCalledWith(TENANT, 'oi');
  });

  it('com gatilho: decide transbordar sem resposta nem custo de IA', async () => {
    vi.mocked(detectarTransbordo).mockResolvedValue({ motivo: 'risco', termo: 'procon' });

    await expect(transbordoAntesDaIA(TENANT, 'vou ao procon')).resolves.toEqual({
      decisao: 'transbordar',
      motivo: 'risco',
      termo: 'procon',
      resposta: null,
      contextoVersao: null,
      modelo: null,
      custoCentavos: null,
    });
  });

  it('erro de leitura relança (a rodada repete)', async () => {
    vi.mocked(detectarTransbordo).mockRejectedValue(new Error('banco'));

    await expect(transbordoAntesDaIA(TENANT, 'oi')).rejects.toThrow('banco');
  });
});
