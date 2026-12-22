import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ESTADOS_DA_EXECUCAO as E, TIPOS_DE_ACAO } from '../constants.js';

const repo = vi.hoisted(() => ({
  contarReativacoes: vi.fn(),
  contarMensagensDaPessoa: vi.fn(async () => 0),
  reservarExecucao: vi.fn(),
  mudarEstadoDaExecucao: vi.fn(),
  buscarUsuario: vi.fn(),
}));
const crm = vi.hoisted(() => ({
  filtrarPessoasSemInteracao: vi.fn(),
  podeReceberMarketing: vi.fn(async () => ({ permitido: true })),
  criarTarefa: vi.fn(async () => ({ criada: true, tarefa: { id: 't1' } })),
}));
const atendimento = vi.hoisted(() => ({
  impedimentoDoTemplateAutomatico: vi.fn(),
  listarPessoasSemInteracao: vi.fn(),
  enviarTemplateAutomatico: vi.fn(),
  pessoaComContatoBloqueado: vi.fn(async () => false),
  ultimasMensagensDoCliente: vi.fn(async () => []),
  situacaoDaConversaSemResposta: vi.fn(async () => 'sem_resposta'),
  proximaAberturaDoAtendimento: vi.fn(async () => null),
}));
const configuracao = vi.hoisted(() => ({ valor: {} }));

vi.mock('../adapters/execucoes.repository.js', () => repo);

vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js', () => ({
  obterConfiguracao: async () => ({ valor: configuracao.valor, atualizadoPor: 'dono' }),
}));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: (chave) => (chave === 'crm' ? crm : atendimento),
}));

const { reativarSemInteracao } = await import('./tempo.service.js');

const TENANT = 'tenant';
const IDS = { gatilho: randomUUID(), funil: randomUUID(), template: randomUUID() };
const SILENCIO_DIAS = 30;

const gatilho = {
  id: IDS.gatilho,
  ativo: true,
  quando: 'sem_interacao',
  pipelineId: IDS.funil,
  etapa: 'proposta',
  espera: { quantidade: SILENCIO_DIAS, unidade: 'dias' },
  intervaloMinimoDias: SILENCIO_DIAS,
  acoes: [
    { tipo: TIPOS_DE_ACAO.CRIAR_TAREFA, titulo: 'Ligar' },
    { tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE, templateId: IDS.template },
  ],
};

const pessoas = ['p1', 'p2'].map((id) => ({
  pessoaId: id,
  conversaId: `c-${id}`,
  ultimaMensagemId: `m-${id}`,
}));

describe('reativação (S3-D03)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configuracao.valor = { gatilhos: [gatilho] };
    repo.buscarUsuario.mockResolvedValue({ id: 'dono', papel: 'DONO', ativo: true });
    repo.contarReativacoes.mockResolvedValue(0);

    repo.reservarExecucao.mockImplementation(async (_t, dados) => ({
      ...dados,
      id: `${dados.pessoaId}-${dados.acaoIndice}`,
      criadaEm: new Date(),
    }));

    atendimento.impedimentoDoTemplateAutomatico.mockResolvedValue(null);
    atendimento.listarPessoasSemInteracao.mockResolvedValue(pessoas);
    atendimento.enviarTemplateAutomatico.mockResolvedValue({ enviado: true });
    crm.filtrarPessoasSemInteracao.mockResolvedValue(['p1', 'p2']);
  });

  it.each(['numero_pausado', 'template_nao_aprovado'])(
    '%s: não reserva ninguém',
    async (motivo) => {
      atendimento.impedimentoDoTemplateAutomatico.mockResolvedValue(motivo);

      expect(await reativarSemInteracao(TENANT)).toBe(0);
      expect(repo.reservarExecucao).not.toHaveBeenCalled();
    },
  );

  it('sem DONO que responda: não reserva ninguém', async () => {
    repo.buscarUsuario.mockResolvedValue({ id: 'dono', papel: 'OPERADOR', ativo: true });

    expect(await reativarSemInteracao(TENANT)).toBe(0);
    expect(repo.reservarExecucao).not.toHaveBeenCalled();
  });

  it('pausou no meio da rodada: para na primeira pessoa', async () => {
    atendimento.enviarTemplateAutomatico.mockResolvedValue({
      enviado: false,
      motivo: 'numero_pausado',
    });

    expect(await reativarSemInteracao(TENANT)).toBe(1);
    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(1);
  });

  it('o intervalo não conta a tarefa do próprio disparo: o template sai', async () => {
    await reativarSemInteracao(TENANT);

    expect(repo.contarReativacoes).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        excetoDisparo: { eventoId: 're:m-p1', gatilhoId: gatilho.id },
      }),
    );

    expect(repo.mudarEstadoDaExecucao).toHaveBeenCalledWith(
      TENANT,
      'p1-1',
      expect.objectContaining({ estado: E.EXECUTADA }),
    );
  });
});
