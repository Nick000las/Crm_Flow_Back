import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { inserirOpcoes } from '../adapters/crm-options.repository.js';
import {
  buscarPipelines,
  inserirPipelineDeAtendimento,
  inserirPipelineDentroDoLimite,
  inserirPipelinePadrao,
} from '../adapters/crm-pipelines.repository.js';
import {
  CATEGORIAS_STATUS,
  CHAVES_CONFIG_CRM,
  MODELOS_FUNIL_PADRAO,
  PIPELINES,
  STATUS_DE_VENDAS_NOVO,
  STATUS_DO_ATENDIMENTO,
  TIPOS_PIPELINE,
} from '../constants.js';
import {
  criarPipeline,
  listarModelosDeFunil,
  montarStatusDoModelo,
  reconciliarPipelines,
} from './pipelines.service.js';

vi.mock('../adapters/crm-pipelines.repository.js', () => ({
  buscarPipelines: vi.fn(),
  inserirPipelineDeAtendimento: vi.fn(),
  inserirPipelineDentroDoLimite: vi.fn(),
  inserirPipelinePadrao: vi.fn(),
}));

vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js', () => ({
  lerConfiguracao: vi.fn(),
}));

vi.mock('../adapters/crm-options.repository.js', () => ({ inserirOpcoes: vi.fn() }));

const TENANT = 'tenant';
const PROBABILIDADE_QUALQUER = 50;
const DIAS_QUALQUER = 3;
const PROBABILIDADE_GANHO = 100;
const PROBABILIDADE_ABERTA = 10;
const DIAS_ABERTA = 1;
const FUNIS_USADOS = 2;
const VENDAS = { id: 'vendas', tipo: TIPOS_PIPELINE.VENDAS };
const ATENDIMENTO = { id: 'atendimento', tipo: TIPOS_PIPELINE.ATENDIMENTO };

/** Configuração de fábrica, com o limite e os modelos trocáveis por teste. */
function configurar({ limite = PIPELINES.LIMITE_POR_TENANT, modelos = MODELOS_FUNIL_PADRAO } = {}) {
  vi.mocked(lerConfiguracao).mockImplementation(async (_tenant, chave) =>
    chave === CHAVES_CONFIG_CRM.LIMITE_FUNIS ? limite : modelos,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  configurar();
  vi.mocked(inserirPipelineDeAtendimento).mockResolvedValue(ATENDIMENTO);
});

describe('reconciliarPipelines', () => {
  it('tenant novo: cria os dois e os status do Atendimento nele', async () => {
    vi.mocked(buscarPipelines)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([VENDAS])
      .mockResolvedValueOnce([VENDAS, ATENDIMENTO]);

    await expect(reconciliarPipelines(TENANT)).resolves.toEqual({
      criados: [VENDAS, ATENDIMENTO].length,
    });

    expect(inserirPipelineDeAtendimento).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ statusInicial: STATUS_DO_ATENDIMENTO[0].key, position: 1 }),
    );

    expect(inserirOpcoes).toHaveBeenCalledWith(
      TENANT,
      'status',
      expect.arrayContaining([expect.objectContaining({ key: STATUS_DO_ATENDIMENTO[0].key })]),
      ATENDIMENTO.id,
    );
  });

  it('já tem pipeline de atendimento, mesmo renomeado: não recria', async () => {
    vi.mocked(buscarPipelines).mockResolvedValue([VENDAS, { ...ATENDIMENTO, nome: 'Pós-venda' }]);

    await expect(reconciliarPipelines(TENANT)).resolves.toEqual({ criados: 0 });

    expect(inserirPipelinePadrao).toHaveBeenCalledTimes(1);
    expect(inserirPipelineDeAtendimento).not.toHaveBeenCalled();
    expect(inserirOpcoes).not.toHaveBeenCalled();
  });
});

describe('criarPipeline', () => {
  const dados = { nome: 'Recompra', tipo: TIPOS_PIPELINE.VENDAS };

  it('cria respeitando o limite', async () => {
    vi.mocked(inserirPipelineDentroDoLimite).mockResolvedValue(VENDAS);
    await expect(criarPipeline(TENANT, dados)).resolves.toMatchObject(VENDAS);

    expect(inserirPipelineDentroDoLimite).toHaveBeenCalledWith(
      TENANT,
      dados,
      PIPELINES.LIMITE_POR_TENANT,
      STATUS_DE_VENDAS_NOVO,
    );
  });

  it('os modelos de status nascem com dias de esfriar só nos abertos', () => {
    for (const modelo of [STATUS_DE_VENDAS_NOVO, STATUS_DO_ATENDIMENTO]) {
      for (const status of modelo) {
        const aberto = status.category === CATEGORIAS_STATUS.ABERTO;

        expect(status.staleDays !== undefined, status.key).toBe(aberto);
      }
    }
  });

  it('acima do limite: 400 no campo pipeline', async () => {
    vi.mocked(inserirPipelineDentroDoLimite).mockResolvedValue(undefined);

    await expect(criarPipeline(TENANT, dados)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { pipeline: [expect.stringContaining(String(PIPELINES.LIMITE_POR_TENANT))] },
    });
  });
});

describe('criarPipeline: limite lido da configuração', () => {
  it('usa o limite gravado, sem texto fixo de Vendas e Pós-venda', async () => {
    const LIMITE = 9;

    configurar({ limite: LIMITE });
    vi.mocked(inserirPipelineDentroDoLimite).mockResolvedValue(undefined);

    expect(inserirPipelineDentroDoLimite).not.toHaveBeenCalled();

    const erro = await criarPipeline(TENANT, { nome: 'X', tipo: TIPOS_PIPELINE.VENDAS }).catch(
      (falha) => falha,
    );

    expect(inserirPipelineDentroDoLimite).toHaveBeenCalledWith(
      TENANT,
      { nome: 'X', tipo: TIPOS_PIPELINE.VENDAS },
      LIMITE,
      STATUS_DE_VENDAS_NOVO,
    );

    expect(erro.fields.pipeline[0]).toContain(`${LIMITE} funis`);
    expect(erro.fields.pipeline[0]).toContain('plano permite mudar');
    expect(erro.fields.pipeline[0]).not.toContain('Vendas e Pós-venda');
  });
});

describe('criarPipeline por modelo', () => {
  it('modelo desconhecido: 400 dizendo quais existem, sem tocar no banco', async () => {
    await expect(
      criarPipeline(TENANT, { nome: 'X', modeloId: 'nao_existe' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { modeloId: [expect.stringContaining('vendas_simples, clinica_agendamento')] },
    });

    expect(inserirPipelineDentroDoLimite).not.toHaveBeenCalled();
  });

  it('o tipo do funil vem do modelo (Pós-venda é atendimento)', async () => {
    vi.mocked(inserirPipelineDentroDoLimite).mockResolvedValue(ATENDIMENTO);
    await criarPipeline(TENANT, { nome: 'Pós', modeloId: 'pos_venda' });

    expect(inserirPipelineDentroDoLimite).toHaveBeenCalledWith(
      TENANT,
      { nome: 'Pós', tipo: TIPOS_PIPELINE.ATENDIMENTO },
      PIPELINES.LIMITE_POR_TENANT,
      expect.any(Function),
    );
  });
});

describe('montarStatusDoModelo', () => {
  it.each(MODELOS_FUNIL_PADRAO)('$id: valores do modelo, na ordem, chaves únicas', (modelo) => {
    const status = montarStatusDoModelo(modelo, new Set());

    expect(status.map((item) => item.label)).toEqual(modelo.etapas.map((etapa) => etapa.nome));
    expect(new Set(status.map((item) => item.key)).size).toBe(status.length);

    status.forEach((item, indice) => {
      const etapa = modelo.etapas[indice];

      expect(item.color).toBe(etapa.cor);
      expect(item.category).toBe(etapa.categoria);
      expect(item.key).toMatch(/^[a-z0-9_]+$/);

      if (etapa.categoria === CATEGORIAS_STATUS.ABERTO) {
        expect(item.probabilidadePadrao).toBe(etapa.probabilidade);
        expect(item.staleDays).toBe(etapa.diasParaEsfriar);
      } else {
        expect(item.staleDays).toBeNull();
      }
    });

    expect(status.some((item) => item.category === CATEGORIAS_STATUS.GANHO)).toBe(true);
    expect(status.some((item) => item.category === CATEGORIAS_STATUS.PERDIDO)).toBe(true);
    expect(status.some((item) => item.category === CATEGORIAS_STATUS.ABERTO)).toBe(true);
  });

  it('ganho 100 e perdido 0, mesmo que o modelo diga outra coisa', () => {
    const [ganho, perdido] = montarStatusDoModelo(
      {
        etapas: [
          {
            nome: 'Fechou',
            cor: '#22C55E',
            categoria: 'ganho',
            probabilidade: PROBABILIDADE_QUALQUER,
            diasParaEsfriar: DIAS_QUALQUER,
          },
          {
            nome: 'Caiu',
            cor: '#EF4444',
            categoria: 'perdido',
            probabilidade: PROBABILIDADE_QUALQUER,
            diasParaEsfriar: DIAS_QUALQUER,
          },
        ],
      },
      new Set(),
    );

    expect(ganho).toMatchObject({ probabilidadePadrao: PROBABILIDADE_GANHO, staleDays: null });
    expect(perdido).toMatchObject({ probabilidadePadrao: 0, staleDays: null });
  });

  it('chave em uso em outro funil ganha sufixo; nome sem letras cai em "etapa"', () => {
    const status = montarStatusDoModelo(
      {
        etapas: [
          {
            nome: 'Novo',
            cor: '#3B82F6',
            categoria: 'aberto',
            probabilidade: PROBABILIDADE_ABERTA,
            diasParaEsfriar: DIAS_ABERTA,
          },
          {
            nome: 'Novo',
            cor: '#3B82F6',
            categoria: 'aberto',
            probabilidade: PROBABILIDADE_ABERTA,
            diasParaEsfriar: DIAS_ABERTA,
          },
          {
            nome: '???',
            cor: '#3B82F6',
            categoria: 'aberto',
            probabilidade: PROBABILIDADE_ABERTA,
            diasParaEsfriar: DIAS_ABERTA,
          },
        ],
      },
      new Set(['novo', 'novo_2']),
    );

    expect(status.map((item) => item.key)).toEqual(['novo_3', 'novo_4', 'etapa']);
  });
});

describe('listarModelosDeFunil', () => {
  it('devolve limite, usados e os modelos com as etapas', async () => {
    const LIMITE = 7;

    configurar({ limite: LIMITE });
    vi.mocked(buscarPipelines).mockResolvedValue([VENDAS, ATENDIMENTO]);

    const resposta = await listarModelosDeFunil(TENANT);

    expect(resposta).toMatchObject({ limite: LIMITE, usados: FUNIS_USADOS });
    expect(resposta.modelos).toHaveLength(MODELOS_FUNIL_PADRAO.length);

    expect(resposta.modelos[0]).toEqual({
      id: 'vendas_simples',
      nome: 'Vendas simples',
      efeito: expect.any(String),
      tipo: 'vendas',
      etapas: expect.arrayContaining([
        {
          nome: 'Novo',
          cor: '#3B82F6',
          categoria: 'aberto',
          probabilidade: PROBABILIDADE_ABERTA,
          diasParaEsfriar: DIAS_ABERTA,
        },
      ]),
    });
  });
});
