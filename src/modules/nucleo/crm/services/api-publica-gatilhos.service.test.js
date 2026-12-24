import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { acharChaveDeConfiguracao } from '#core/configuracao-tenant/registro.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { buscarOportunidadesDaPessoa } from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import { CATEGORIAS_STATUS } from '../constants.js';
import {
  etapaParaOBotNaConfiguracao,
  etapasAbertasDaPessoa,
  listarEtapasDosFunis,
} from './api-publica-gatilhos.service.js';

vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js', () => ({
  lerConfiguracao: vi.fn(),
}));

vi.mock('#core/configuracao-tenant/registro.js', () => ({ acharChaveDeConfiguracao: vi.fn() }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../adapters/crm-oportunidades.repository.js', () => ({
  buscarOportunidadesDaPessoa: vi.fn(),
}));

vi.mock('../adapters/crm-options.repository.js', () => ({ buscarStatusDoPipeline: vi.fn() }));
vi.mock('../adapters/crm-pipelines.repository.js', () => ({ buscarPipelines: vi.fn() }));

vi.mock('./api-publica.service.js', async () => {
  const { erroDeValidacao } = await import('#core/errors/app-error.js');

  return {
    validar(schema, valor) {
      const resultado = schema.safeParse(valor);

      if (!resultado.success) {
        throw erroDeValidacao('entrada', 'inválido');
      }

      return resultado.data;
    },
  };
});

const TENANT = '00000000-0000-4000-8000-000000000001';
const PESSOA = '00000000-0000-4000-8000-000000000002';

beforeEach(() => {
  vi.resetAllMocks();
  moduloAtivo.mockResolvedValue(true);
  acharChaveDeConfiguracao.mockReturnValue({});
});

describe('listarEtapasDosFunis', () => {
  it('só funis e etapas ativos, sem outros dados', async () => {
    buscarPipelines.mockResolvedValue([
      { id: 'a', nome: 'Vendas', tipo: 'sales', ativo: true, extra: 1 },
      { id: 'b', nome: 'Velho', tipo: 'sales', ativo: false },
    ]);

    buscarStatusDoPipeline.mockResolvedValue([
      { key: 'novo', label: 'Novo', category: CATEGORIAS_STATUS.ABERTO, ativo: true },
      { key: 'x', label: 'X', category: CATEGORIAS_STATUS.ABERTO, ativo: false },
    ]);

    await expect(listarEtapasDosFunis(TENANT)).resolves.toEqual({
      funis: [
        {
          id: 'a',
          nome: 'Vendas',
          tipo: 'sales',
          etapas: [{ chave: 'novo', nome: 'Novo', categoria: CATEGORIAS_STATUS.ABERTO }],
        },
      ],
    });

    expect(buscarPipelines).toHaveBeenCalledWith(TENANT);
    expect(buscarStatusDoPipeline).toHaveBeenCalledTimes(1);
    expect(buscarStatusDoPipeline).toHaveBeenCalledWith(TENANT, 'a');
  });

  it('CRM desligado: nenhum funil', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(listarEtapasDosFunis(TENANT)).resolves.toEqual({ funis: [] });
    expect(buscarPipelines).not.toHaveBeenCalled();
  });

  it('tenant inválido: 400', async () => {
    await expect(listarEtapasDosFunis('x')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });
  });
});

describe('etapasAbertasDaPessoa', () => {
  it('só negócios abertos e não arquivados', async () => {
    const deal = { id: 'd1', pipeline_id: 'p', status: 'novo', status_category: 'aberto' };

    buscarOportunidadesDaPessoa.mockResolvedValue([
      deal,
      { ...deal, id: 'd2', status_category: CATEGORIAS_STATUS.GANHO },
      { ...deal, id: 'd3', archived_at: new Date() },
    ]);

    await expect(etapasAbertasDaPessoa(TENANT, PESSOA)).resolves.toEqual([
      { oportunidadeId: 'd1', pipelineId: 'p', etapa: 'novo' },
    ]);

    expect(buscarOportunidadesDaPessoa).toHaveBeenCalledWith(TENANT, PESSOA);
  });

  it('CRM desligado: nenhum', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(etapasAbertasDaPessoa(TENANT, PESSOA)).resolves.toEqual([]);
    expect(buscarOportunidadesDaPessoa).not.toHaveBeenCalled();
  });
});

describe('etapaParaOBotNaConfiguracao', () => {
  const item = { pipelineId: 'p', etapa: 'proposta', pararBot: true };

  it('true só com o mesmo funil, etapa e pararBot', async () => {
    lerConfiguracao.mockResolvedValue({ etapas: [item] });

    await expect(etapaParaOBotNaConfiguracao(TENANT, 'p', 'proposta')).resolves.toBe(true);
    await expect(etapaParaOBotNaConfiguracao(TENANT, 'outro', 'proposta')).resolves.toBe(false);
    await expect(etapaParaOBotNaConfiguracao(TENANT, 'p', 'outra')).resolves.toBe(false);
    expect(lerConfiguracao).toHaveBeenCalledWith(TENANT, expect.any(String));
  });

  it('pararBot desligado ou valor sem lista: false', async () => {
    lerConfiguracao.mockResolvedValueOnce({ etapas: [{ ...item, pararBot: false }] });
    lerConfiguracao.mockResolvedValueOnce(null);

    await expect(etapaParaOBotNaConfiguracao(TENANT, 'p', 'proposta')).resolves.toBe(false);
    await expect(etapaParaOBotNaConfiguracao(TENANT, 'p', 'proposta')).resolves.toBe(false);
  });

  it('chave não registrada no processo: false sem ler', async () => {
    acharChaveDeConfiguracao.mockImplementation(() => {
      throw new Error('sem chave');
    });

    await expect(etapaParaOBotNaConfiguracao(TENANT, 'p', 'proposta')).resolves.toBe(false);
    expect(lerConfiguracao).not.toHaveBeenCalled();
  });

  it('erro de leitura sobe (quem chama decide pelo lado seguro)', async () => {
    lerConfiguracao.mockRejectedValue(new Error('falhou'));

    await expect(etapaParaOBotNaConfiguracao(TENANT, 'p', 'proposta')).rejects.toThrow('falhou');
  });
});
