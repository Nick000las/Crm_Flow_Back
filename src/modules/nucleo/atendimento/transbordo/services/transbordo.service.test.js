import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  definirConfigDoTransbordo,
  detectarTransbordo,
  obterConfigDoTransbordo,
  registrarTransbordo,
} from './transbordo.service.js';

const mocks = vi.hoisted(() => ({
  lerConfigDoTransbordo: vi.fn(),
  gravarConfigDoTransbordo: vi.fn(),
  marcarAguardandoHumano: vi.fn(),
  avisarSemFalhar: vi.fn(),
  rotearAposTransbordo: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/roteamento/roteamento.publico.js', () => ({
  rotearAposTransbordo: mocks.rotearAposTransbordo,
}));

vi.mock('../adapters/transbordo.repository.js', () => ({
  lerConfigDoTransbordo: mocks.lerConfigDoTransbordo,
  gravarConfigDoTransbordo: mocks.gravarConfigDoTransbordo,
  marcarAguardandoHumano: mocks.marcarAguardandoHumano,
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: mocks.avisarSemFalhar,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.lerConfigDoTransbordo.mockResolvedValue(null);
  mocks.marcarAguardandoHumano.mockResolvedValue(true);
  mocks.avisarSemFalhar.mockResolvedValue(undefined);
});

describe('registrarTransbordo (S1-D04)', () => {
  it.each([
    ['pedido_do_cliente', 'pedido_do_cliente', 'atendente'],
    ['assunto_do_dono', 'regra', 'reembolso'],
    ['palavra_de_risco', 'palavra_de_risco', 'procon'],
    ['decisao_do_modelo', 'regra', null],
  ])(
    'motivo %s grava gatilho %s, motivo e termo na conversa e avisa',
    async (motivo, gatilho, termo) => {
      await expect(
        registrarTransbordo({
          tenantId: TENANT,
          conversaId: CONVERSA,
          rodadaId: RODADA,
          motivo,
          termo,
        }),
      ).resolves.toBe(true);

      expect(mocks.marcarAguardandoHumano).toHaveBeenCalledWith(TENANT, {
        conversaId: CONVERSA,
        rodadaId: RODADA,
        gatilho,
        motivo,
        termo,
      });

      expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'transbordo');

      // S3-C02: a conversa que passou para a equipe pede o roteamento (que confere a chave).
      expect(mocks.rotearAposTransbordo).toHaveBeenCalledWith({
        tenantId: TENANT,
        conversaId: CONVERSA,
      });
    },
  );

  it('conversa que já aguardava humano: não avisa de novo', async () => {
    mocks.marcarAguardandoHumano.mockResolvedValue(false);

    await expect(
      registrarTransbordo({ tenantId: TENANT, conversaId: CONVERSA, motivo: 'sem_ia' }),
    ).resolves.toBe(false);

    expect(mocks.avisarSemFalhar).not.toHaveBeenCalled();
    expect(mocks.rotearAposTransbordo).not.toHaveBeenCalled();
  });

  it('banco fora: não lança', async () => {
    mocks.marcarAguardandoHumano.mockRejectedValue(new Error('banco fora'));

    await expect(
      registrarTransbordo({ tenantId: TENANT, conversaId: CONVERSA, motivo: 'sem_ia' }),
    ).resolves.toBe(false);
  });
});

describe('detectarTransbordo', () => {
  it('o padrão vale sem configuração', async () => {
    await expect(detectarTransbordo(TENANT, 'quero um atendente')).resolves.toMatchObject({
      gatilho: 'pedido_do_cliente',
    });
  });

  it('o que o dono acrescentou vale junto com o padrão', async () => {
    mocks.lerConfigDoTransbordo.mockResolvedValue({
      pedidoHumano: ['vendedor'],
      palavrasDeRisco: ['anvisa'],
      assuntosParaHumano: ['orçamento grande'],
    });

    await expect(detectarTransbordo(TENANT, 'chama o vendedor')).resolves.toMatchObject({
      gatilho: 'pedido_do_cliente',
      termo: 'vendedor',
    });

    await expect(detectarTransbordo(TENANT, 'vou na ANVISA')).resolves.toMatchObject({
      gatilho: 'palavra_de_risco',
    });

    await expect(detectarTransbordo(TENANT, 'é um orcamento grande')).resolves.toMatchObject({
      gatilho: 'regra',
      motivo: 'assunto_do_dono',
    });

    await expect(detectarTransbordo(TENANT, 'atendente?')).resolves.toMatchObject({
      termo: 'atendente',
    });
  });

  it('sem texto não lê a configuração', async () => {
    await expect(detectarTransbordo(TENANT, null)).resolves.toBeNull();
    expect(mocks.lerConfigDoTransbordo).not.toHaveBeenCalled();
  });
});

describe('configuração', () => {
  it('devolve o padrão fixo e as listas do dono', async () => {
    const config = await obterConfigDoTransbordo(TENANT);

    expect(config.padrao.pedidoHumano).toContain('atendente');
    expect(config.padrao.palavrasDeRisco).toContain('procon');
    expect(config).toMatchObject({ pedidoHumano: [], assuntosParaHumano: [], atualizadoEm: null });
  });

  it('grava as três listas com quem alterou', async () => {
    const entrada = {
      pedidoHumano: ['vendedor'],
      palavrasDeRisco: [],
      assuntosParaHumano: ['reembolso'],
      usuarioId: USUARIO,
    };

    await definirConfigDoTransbordo(TENANT, entrada);

    expect(mocks.gravarConfigDoTransbordo).toHaveBeenCalledWith(TENANT, entrada);
  });
});
