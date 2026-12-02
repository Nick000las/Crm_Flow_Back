import { beforeEach, describe, expect, it, vi } from 'vitest';

import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';

import { NOTIFICACOES_PIPELINE } from '../constants/oportunidades.js';
import { TIPOS_PIPELINE } from '../constants/pipelines.js';
import {
  notificarAtendimentosCriados,
  notificarOportunidadeAtribuida,
  notificarOportunidadeMovida,
  notificarOrigemReaberta,
} from './notificacoes-pipeline.service.js';

vi.mock('#core/notificacoes/notificacoes.js', () => ({
  criarNotificacoes: vi.fn(),
  donosAtivosDoTenant: vi.fn(),
}));

const TENANT = 'tenant-1';

describe('notificacoes-pipeline.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(criarNotificacoes).mockResolvedValue(1);
    vi.mocked(donosAtivosDoTenant).mockResolvedValue(['dono-1', 'dono-2']);
  });

  it('notifica responsável quando novo atendimento é criado automaticamente', async () => {
    await notificarAtendimentosCriados(
      TENANT,
      [
        {
          id: 'deal-atend-1',
          leadId: 'lead-1',
          leadNome: 'Maria Silva',
          pipelineId: 'pipe-atend',
          pipelineNome: 'Onboarding',
          statusLabel: 'Aguardando início',
          responsavelId: 'u-atend',
        },
      ],
      'u-vendedor',
    );

    expect(criarNotificacoes).toHaveBeenCalledWith(TENANT, [
      {
        usuarioId: 'u-atend',
        modulo: NOTIFICACOES_PIPELINE.MODULO,
        tipo: NOTIFICACOES_PIPELINE.ATENDIMENTO_CRIADO,
        titulo: 'Novo atendimento aberto',
        corpo: '"Maria Silva" entrou em Onboarding (Aguardando início)',
        dados: {
          rota: NOTIFICACOES_PIPELINE.ROTA,
          pipelineId: 'pipe-atend',
          leadId: 'lead-1',
          oportunidadeId: 'deal-atend-1',
        },
        chaveDedup: `${NOTIFICACOES_PIPELINE.ATENDIMENTO_CRIADO}:deal-atend-1`,
      },
    ]);
  });

  it('quando atendimento nasce sem responsável, avisa donos ativos exceto o autor', async () => {
    await notificarAtendimentosCriados(
      TENANT,
      [
        {
          id: 'deal-atend-2',
          leadId: 'lead-2',
          leadNome: 'João',
          pipelineId: 'pipe-atend',
          pipelineNome: 'Suporte',
          statusLabel: 'Triagem',
          responsavelId: null,
        },
      ],
      'dono-1',
    );

    expect(donosAtivosDoTenant).toHaveBeenCalledWith(TENANT);

    expect(criarNotificacoes).toHaveBeenCalledWith(TENANT, [
      expect.objectContaining({
        usuarioId: 'dono-2',
        tipo: NOTIFICACOES_PIPELINE.ATENDIMENTO_CRIADO,
      }),
    ]);
  });

  it('notifica o responsável do atendimento quando a venda de origem é reaberta', async () => {
    await notificarOrigemReaberta(
      TENANT,
      [
        {
          id: 'deal-atend-1',
          leadId: 'lead-1',
          leadNome: 'Empresa Acme',
          pipelineId: 'pipe-atend',
          pipelineNome: 'Pós-venda',
          responsavelId: 'u-atend',
          reabertaEm: new Date('2026-12-01T10:00:00.000Z'),
        },
      ],
      'u-vendedor',
    );

    expect(criarNotificacoes).toHaveBeenCalledWith(TENANT, [
      expect.objectContaining({
        usuarioId: 'u-atend',
        tipo: NOTIFICACOES_PIPELINE.ORIGEM_REABERTA,
        titulo: 'Venda de origem reaberta',
        corpo: 'A venda de "Empresa Acme" foi reaberta; revise o atendimento em Pós-venda.',
      }),
    ]);
  });

  it('usa texto de atendimento vs oportunidade ao atribuir e mover', async () => {
    await notificarOportunidadeAtribuida(
      TENANT,
      {
        oportunidadeId: 'op-1',
        leadId: 'lead-1',
        leadNome: 'Cliente A',
        pipelineId: 'pipe-atend',
        pipelineNome: 'Implantação',
        pipelineTipo: TIPOS_PIPELINE.ATENDIMENTO,
        responsavelId: 'u-2',
        atualizadaEm: new Date('2026-12-01T10:00:00.000Z'),
      },
      'u-1',
    );

    expect(criarNotificacoes).toHaveBeenLastCalledWith(TENANT, [
      expect.objectContaining({
        usuarioId: 'u-2',
        tipo: NOTIFICACOES_PIPELINE.OPORTUNIDADE_ATRIBUIDA,
        titulo: 'Atendimento atribuído a você',
      }),
    ]);

    await notificarOportunidadeMovida(
      TENANT,
      {
        oportunidadeId: 'op-2',
        leadId: 'lead-2',
        leadNome: 'Cliente B',
        pipelineId: 'pipe-vendas',
        pipelineNome: 'Vendas',
        pipelineTipo: TIPOS_PIPELINE.VENDAS,
        statusKey: 'proposta',
        statusLabel: 'Proposta enviada',
        responsavelId: 'u-3',
        atualizadaEm: new Date('2026-12-01T10:00:00.000Z'),
      },
      'u-1',
    );

    expect(criarNotificacoes).toHaveBeenLastCalledWith(TENANT, [
      expect.objectContaining({
        usuarioId: 'u-3',
        tipo: NOTIFICACOES_PIPELINE.OPORTUNIDADE_MOVIDA,
        titulo: 'Oportunidade mudou de etapa',
        corpo: '"Cliente B" foi para "Proposta enviada" (Vendas)',
      }),
    ]);
  });

  it('não notifica quando o ator é o próprio responsável e ignora erro de banco', async () => {
    await notificarOportunidadeMovida(
      TENANT,
      {
        oportunidadeId: 'op-1',
        leadId: 'lead-1',
        pipelineId: 'pipe-1',
        statusKey: 'ganho',
        responsavelId: 'u-1',
      },
      'u-1',
    );

    expect(criarNotificacoes).not.toHaveBeenCalled();

    vi.mocked(criarNotificacoes).mockRejectedValueOnce(new Error('falha'));

    await expect(
      notificarOportunidadeMovida(
        TENANT,
        {
          oportunidadeId: 'op-1',
          leadId: 'lead-1',
          pipelineId: 'pipe-1',
          statusKey: 'ganho',
          responsavelId: 'u-2',
        },
        'u-1',
      ),
    ).resolves.toBe(0);
  });
});
