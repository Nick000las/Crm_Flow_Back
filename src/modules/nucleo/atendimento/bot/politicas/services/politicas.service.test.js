import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CHAVE_DAS_POLITICAS, LIMITES_DAS_POLITICAS } from '../politicas.js';
import { definirPoliticas, lerPoliticasDoTenant, obterPoliticas } from './politicas.service.js';

const mocks = vi.hoisted(() => ({
  lerConfiguracao: vi.fn(),
  obterConfiguracao: vi.fn(),
  salvarConfiguracao: vi.fn(),
}));

vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js', () => ({
  lerConfiguracao: mocks.lerConfiguracao,
  obterConfiguracao: mocks.obterConfiguracao,
  salvarConfiguracao: mocks.salvarConfiguracao,
}));

const VALOR = {
  fechamento: { conduzirProximoPasso: true },
  geografia: { ligada: true, convitePresencial: true, cidades: ['Campinas'] },
};

const ATOR = { tenantId: 'tenant-a', usuarioId: 'dono-a', papel: 'DONO', origem: 'usuario' };

/** Linhas da prévia: cabeçalho, fechamento e geografia. */
const LINHAS_COM_AS_DUAS_LIGADAS = 3;
const INDICE_DA_GEOGRAFIA = 2;
const VERSAO_NOVA = 4;
const VERSAO_ATUAL = 3;

describe('serviço das políticas do bot (S2-AJ05)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('o orquestrador lê a chave do tenant (valor que vale, com o padrão do segmento)', async () => {
    mocks.lerConfiguracao.mockResolvedValue(VALOR);

    await expect(lerPoliticasDoTenant('tenant-a')).resolves.toBe(VALOR);
    expect(mocks.lerConfiguracao).toHaveBeenCalledWith('tenant-a', CHAVE_DAS_POLITICAS);
  });

  it('o GET traz origem, autor e a prévia das linhas que o bot recebe', async () => {
    mocks.obterConfiguracao.mockResolvedValue({
      valor: VALOR,
      fonte: 'tenant',
      segmento: 'clinica',
      versao: VERSAO_ATUAL,
      atualizadoEm: '2026-12-10T10:00:00.000Z',
      atualizadoPor: 'dono-a',
    });

    const dados = await obterPoliticas('tenant-a');

    expect(dados).toMatchObject({
      politicas: VALOR,
      fonte: 'tenant',
      segmento: 'clinica',
      versao: VERSAO_ATUAL,
      atualizadoPor: 'dono-a',
      limites: { cidades: LIMITES_DAS_POLITICAS.CIDADES },
    });

    expect(dados.previa).toHaveLength(LINHAS_COM_AS_DUAS_LIGADAS);
    expect(dados.previa[INDICE_DA_GEOGRAFIA]).toContain('"Campinas"');
  });

  it('o PUT grava pela camada A18 com o autor do token e devolve o GET', async () => {
    mocks.salvarConfiguracao.mockResolvedValue({});

    mocks.obterConfiguracao.mockResolvedValue({
      valor: VALOR,
      fonte: 'tenant',
      segmento: 'generico',
      versao: VERSAO_NOVA,
      atualizadoEm: null,
      atualizadoPor: 'dono-a',
    });

    const dados = await definirPoliticas(ATOR, VALOR);

    expect(mocks.salvarConfiguracao).toHaveBeenCalledWith(
      'tenant-a',
      CHAVE_DAS_POLITICAS,
      VALOR,
      ATOR,
    );

    expect(dados.versao).toBe(VERSAO_NOVA);
  });
});
