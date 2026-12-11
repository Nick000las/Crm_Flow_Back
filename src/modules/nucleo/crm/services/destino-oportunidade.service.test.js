import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import {
  buscarDestinos,
  removerDestino,
  salvarDestino,
} from '../adapters/crm-destino-oportunidade.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import {
  listarDestinosDaOportunidade,
  removerDestinoDaOportunidade,
  resolverDestino,
  salvarDestinoDaOportunidade,
} from './destino-oportunidade.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

/** S1-B07: quando o destino da oportunidade do Assistente vale, e o que a gestão grava. */

vi.mock('../adapters/crm-destino-oportunidade.repository.js', () => ({
  buscarDestinos: vi.fn(),
  removerDestino: vi.fn(),
  salvarDestino: vi.fn(),
}));

vi.mock('../adapters/crm-options.repository.js', () => ({ buscarStatusDoPipeline: vi.fn() }));

vi.mock('../adapters/crm-pipelines.repository.js', () => ({
  buscarPipelines: vi.fn(),
  buscarChaveDaEntrada: vi.fn().mockResolvedValue(null),
}));

vi.mock('./visibilidade-pipeline.service.js', () => ({ pipelinesOcultos: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const PIPELINE = '00000000-0000-4000-8000-000000000007';
const DONO = '00000000-0000-4000-8000-000000000009';
const ATUALIZADO_EM = new Date('2026-12-01T10:00:00.000Z');
const LINHA = {
  acao: 'lead_qualificado',
  pipelineId: PIPELINE,
  statusKey: 'proposta',
  atualizadoEm: ATUALIZADO_EM,
  pipelineAtivo: true,
  pipelineVisivelOperador: true,
  etapaAtiva: true,
  etapaCategoria: 'aberto',
};

beforeEach(() => {
  vi.clearAllMocks();
  buscarDestinos.mockResolvedValue([LINHA]);
  pipelinesOcultos.mockResolvedValue([]);
  buscarPipelines.mockResolvedValue([{ id: PIPELINE, ativo: true, visivel_operador: true }]);

  buscarStatusDoPipeline.mockResolvedValue([
    { key: 'proposta', category: 'aberto', ativo: true },
    { key: 'antiga', category: 'aberto', ativo: false },
    { key: 'ganho', category: 'ganho', ativo: true },
  ]);
});

describe('resolverDestino', () => {
  it('vale: pipeline ativo e visível, etapa aberta e ativa', async () => {
    expect(await resolverDestino(TENANT, 'lead_qualificado', ROLES.BOT)).toEqual({
      destino: { acao: 'lead_qualificado', pipelineId: PIPELINE, statusKey: 'proposta' },
      causa: null,
    });

    expect(pipelinesOcultos).toHaveBeenCalledWith(TENANT, ROLES.BOT);
  });

  it.each([
    [{ pipelineAtivo: false }, 'pipeline_inativo'],
    [{ etapaAtiva: null, etapaCategoria: null }, 'etapa_inexistente'],
    [{ etapaAtiva: false }, 'etapa_inativa'],
    [{ etapaCategoria: 'ganho' }, 'etapa_fechada'],
  ])('não vale com %o: causa %s', async (mudanca, causa) => {
    buscarDestinos.mockResolvedValue([{ ...LINHA, ...mudanca }]);

    expect(await resolverDestino(TENANT, 'lead_qualificado', ROLES.BOT)).toEqual({
      destino: null,
      causa,
    });
  });

  it('pipeline oculto ao papel (D4), sem linha e ação desconhecida: null', async () => {
    pipelinesOcultos.mockResolvedValue([PIPELINE]);

    expect((await resolverDestino(TENANT, 'lead_qualificado', ROLES.BOT)).causa).toBe(
      'pipeline_oculto',
    );

    buscarDestinos.mockResolvedValue([]);

    expect((await resolverDestino(TENANT, 'lead_qualificado', ROLES.BOT)).causa).toBe(
      'sem_configuracao',
    );

    buscarDestinos.mockClear();

    expect(await resolverDestino(TENANT, 'outra', ROLES.BOT)).toEqual({
      destino: null,
      causa: 'sem_configuracao',
    });

    expect(buscarDestinos).not.toHaveBeenCalled();
  });
});

describe('configuração (gestão)', () => {
  it('lista todas as ações, com o destino e se vale para o Assistente', async () => {
    buscarDestinos.mockResolvedValue([{ ...LINHA, pipelineVisivelOperador: false }]);

    expect(await listarDestinosDaOportunidade(TENANT)).toEqual({
      acoes: [
        {
          acao: 'lead_qualificado',
          label: 'Lead qualificado',
          destino: {
            pipelineId: PIPELINE,
            statusKey: 'proposta',
            valido: false,
            causa: 'pipeline_oculto',
            atualizadoEm: ATUALIZADO_EM,
          },
        },
        { acao: 'pedido_de_orcamento', label: 'Pedido de orçamento', destino: null },
      ],
    });
  });

  it('grava só pipeline ativo e visível e etapa aberta e ativa', async () => {
    await salvarDestinoDaOportunidade(
      TENANT,
      'lead_qualificado',
      { pipelineId: PIPELINE, statusKey: 'proposta' },
      DONO,
    );

    expect(salvarDestino).toHaveBeenCalledWith(TENANT, {
      acao: 'lead_qualificado',
      pipelineId: PIPELINE,
      statusKey: 'proposta',
      usuarioId: DONO,
    });

    for (const statusKey of ['antiga', 'ganho', 'nao-existe']) {
      await expect(
        salvarDestinoDaOportunidade(
          TENANT,
          'lead_qualificado',
          { pipelineId: PIPELINE, statusKey },
          DONO,
        ),
      ).rejects.toMatchObject({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        fields: { statusKey: [expect.any(String)] },
      });
    }

    buscarPipelines.mockResolvedValue([{ id: PIPELINE, ativo: true, visivel_operador: false }]);

    await expect(
      salvarDestinoDaOportunidade(
        TENANT,
        'lead_qualificado',
        { pipelineId: PIPELINE, statusKey: 'proposta' },
        DONO,
      ),
    ).rejects.toMatchObject({ fields: { pipelineId: [expect.any(String)] } });

    buscarPipelines.mockResolvedValue([{ id: PIPELINE, ativo: false, visivel_operador: true }]);

    await expect(
      salvarDestinoDaOportunidade(
        TENANT,
        'lead_qualificado',
        { pipelineId: PIPELINE, statusKey: 'proposta' },
        DONO,
      ),
    ).rejects.toMatchObject({ fields: { pipelineId: [expect.any(String)] } });

    expect(salvarDestino).toHaveBeenCalledTimes(1);
  });

  it('ação desconhecida: 404 ao gravar e ao remover', async () => {
    await expect(
      salvarDestinoDaOportunidade(TENANT, 'outra', { pipelineId: PIPELINE, statusKey: 'x' }, DONO),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    await expect(removerDestinoDaOportunidade(TENANT, 'outra')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await removerDestinoDaOportunidade(TENANT, 'pedido_de_orcamento');

    expect(removerDestino).toHaveBeenCalledWith(TENANT, 'pedido_de_orcamento');
  });
});
