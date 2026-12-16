import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  AUTONOMIAS,
  ESTADOS_DA_EXECUCAO as E,
  MOTIVOS,
  TIPOS_DE_ACAO,
  TRAVAS,
} from '../constants.js';

/** Tarefa e mensagem do mesmo gatilho. */
const DUAS_ACOES = 2;

/** Um banco de execuções em memória, com a mesma trava única da 0188. */
const banco = vi.hoisted(() => ({ linhas: [], usuario: null, laco: false, cascata: 0 }));
const crm = vi.hoisted(() => ({
  criarTarefa: vi.fn(),
  podeReceberMarketing: vi.fn(),
}));
const atendimento = vi.hoisted(() => ({ enviarTemplateAutomatico: vi.fn() }));
const configuracao = vi.hoisted(() => ({ valor: {}, atualizadoPor: null, ativo: true }));

vi.mock('../adapters/execucoes.repository.js', () => ({
  reservarExecucao: vi.fn(async (_tenantId, dados) => {
    const repetida = banco.linhas.some(
      (linha) =>
        linha.eventoId === dados.eventoId &&
        linha.gatilhoId === dados.gatilhoId &&
        linha.acaoIndice === dados.acaoIndice,
    );

    if (repetida) {
      return null;
    }

    const linha = {
      ...dados,
      id: randomUUID(),
      estado: E.PROCESSANDO,
      motivo: null,
      resultado: {},
      criadaEm: new Date(),
    };

    banco.linhas.push(linha);

    return { ...linha };
  }),
  mudarEstadoDaExecucao: vi.fn(async (_tenantId, id, mudanca) => {
    const linha = banco.linhas.find((item) => item.id === id && item.estado === mudanca.deEstado);

    if (!linha) {
      return null;
    }

    Object.assign(linha, {
      estado: mudanca.estado,
      motivo: mudanca.motivo ?? null,
      ...(mudanca.resultado ? { resultado: mudanca.resultado } : {}),
      ...(mudanca.decididoPorId ? { decididoPorId: mudanca.decididoPorId } : {}),
    });

    return { ...linha };
  }),
  buscarExecucao: vi.fn(async (_tenantId, id) => {
    const linha = banco.linhas.find((item) => item.id === id);

    return linha ? { ...linha } : null;
  }),
  buscarUsuario: vi.fn(async () => banco.usuario),
  gatilhoRodouNoNegocio: vi.fn(async () => banco.laco),
  contarExecucoesDoNegocio: vi.fn(async () => banco.cascata),
  contarMensagensDaPessoa: vi.fn(
    async (_tenantId, { pessoaId, excetoId }) =>
      banco.linhas.filter(
        (linha) =>
          linha.pessoaId === pessoaId &&
          linha.acaoTipo === TIPOS_DE_ACAO.ENVIAR_TEMPLATE &&
          [E.PROCESSANDO, E.EXECUTADA].includes(linha.estado) &&
          linha.id !== excetoId,
      ).length,
  ),
  listarExecucoes: vi.fn(async () => banco.linhas),
}));

vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js', () => ({
  obterConfiguracao: vi.fn(async () => ({
    valor: configuracao.valor,
    atualizadoPor: configuracao.atualizadoPor,
  })),
}));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: (chave) => (chave === 'crm' ? crm : atendimento),
}));

vi.mock('#core/tenant/module-access.js', () => ({
  moduloAtivo: vi.fn(async () => configuracao.ativo),
}));

const { aprovarExecucao, descartarExecucao, tratarEventoDoCrm } =
  await import('./motor.service.js');

const tenantId = randomUUID();
const dono = randomUUID();
const funil = randomUUID();
const pessoaId = randomUUID();
const template = randomUUID();

const gatilho = (acoes) => ({ id: randomUUID(), pipelineId: funil, etapa: 'proposta', acoes });
const tarefa = (extra = {}) => ({ tipo: TIPOS_DE_ACAO.CRIAR_TAREFA, titulo: 'Ligar', ...extra });
const mensagem = (extra = {}) => ({
  tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE,
  templateId: template,
  ...extra,
});

let seq = 0;
const evento = () => {
  seq += 1;

  return {
    id: `evento-${seq}`,
    tenantId,
    tipo: 'deal.status_changed',
    entidade: { tipo: 'deal', id: randomUUID() },
    chaves: { leadId: pessoaId, pipelineId: funil, status: 'proposta', statusAnterior: 'novo' },
    criadoEm: new Date().toISOString(),
  };
};

const configurar = (gatilhos, extra = {}) => {
  configuracao.valor = { gatilhos, ...extra };
};

const estados = () => banco.linhas.map((linha) => [linha.acaoTipo, linha.estado, linha.motivo]);

describe('motor dos gatilhos de etapa (teste 10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    banco.linhas = [];
    banco.usuario = { id: dono, papel: 'DONO', ativo: true };
    banco.laco = false;
    banco.cascata = 0;
    configuracao.atualizadoPor = dono;
    configuracao.ativo = true;
    crm.criarTarefa.mockResolvedValue({ criada: true, tarefa: { id: 'tarefa-1' } });
    crm.podeReceberMarketing.mockResolvedValue({ permitido: true, motivo: null });

    atendimento.enviarTemplateAutomatico.mockResolvedValue({
      enviado: true,
      motivo: null,
      conversaId: 'c1',
      mensagemId: 'm1',
      janelaAberta: false,
    });
  });

  it('entrar em "Proposta" cria a tarefa e manda o template, como o DONO que configurou', async () => {
    configurar([gatilho([tarefa(), mensagem()])]);

    await tratarEventoDoCrm(evento(), { tenantId });

    expect(estados()).toEqual([
      ['criar_tarefa', E.EXECUTADA, null],
      ['enviar_template', E.EXECUTADA, null],
    ]);

    expect(crm.criarTarefa.mock.calls[0][0]).toMatchObject({
      usuarioId: dono,
      papel: 'DONO',
      origem: 'sistema',
    });

    expect(crm.criarTarefa.mock.calls[0][2].chave).toMatch(/^automacao:/u);
  });

  it('o mesmo evento entregue duas vezes não dispara de novo (idempotência pelo id do C1)', async () => {
    configurar([gatilho([tarefa(), mensagem()])]);

    const repetido = evento();

    await tratarEventoDoCrm(repetido, { tenantId });
    await tratarEventoDoCrm(repetido, { tenantId });

    expect(crm.criarTarefa).toHaveBeenCalledTimes(1);
    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(1);
    expect(banco.linhas).toHaveLength(DUAS_ACOES);
  });

  it('respeita opt-out: a mensagem não sai, a tarefa sim', async () => {
    configurar([gatilho([tarefa(), mensagem()])]);
    crm.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

    await tratarEventoDoCrm(evento(), { tenantId });

    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();

    expect(estados()).toEqual([
      ['criar_tarefa', E.EXECUTADA, null],
      ['enviar_template', E.PULADA, MOTIVOS.OPT_OUT],
    ]);
  });

  it('tem limite de mensagens automáticas por pessoa por dia', async () => {
    configurar([gatilho([mensagem()])], { mensagensPorPessoaPorDia: 1 });

    await tratarEventoDoCrm(evento(), { tenantId });
    await tratarEventoDoCrm(evento(), { tenantId });

    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(1);
    expect(estados()[1]).toEqual(['enviar_template', E.PULADA, MOTIVOS.LIMITE_DIARIO]);
  });

  it('anti-laço e cascata seguram a ação', async () => {
    configurar([gatilho([tarefa()])]);
    banco.laco = true;

    await tratarEventoDoCrm(evento(), { tenantId });

    banco.laco = false;
    banco.cascata = TRAVAS.CASCATA_POR_HORA + 1;

    await tratarEventoDoCrm(evento(), { tenantId });

    expect(crm.criarTarefa).not.toHaveBeenCalled();
    expect(estados().map(([, , motivo]) => motivo)).toEqual([MOTIVOS.LACO, MOTIVOS.CASCATA]);
  });

  it('sem DONO ativo que responda, nada roda', async () => {
    configurar([gatilho([tarefa()])]);
    banco.usuario = { id: dono, papel: 'OPERADOR', ativo: true };

    await tratarEventoDoCrm(evento(), { tenantId });

    expect(crm.criarTarefa).not.toHaveBeenCalled();
    expect(estados()).toEqual([['criar_tarefa', E.PULADA, MOTIVOS.SEM_RESPONSAVEL]]);
  });

  it('módulo não contratado ou evento que não é entrada: nada é gravado', async () => {
    configurar([gatilho([tarefa()])]);
    configuracao.ativo = false;

    await tratarEventoDoCrm(evento(), { tenantId });

    configuracao.ativo = true;

    await tratarEventoDoCrm(
      { ...evento(), chaves: { leadId: pessoaId, pipelineId: funil, status: 'proposta' } },
      { tenantId },
    );

    expect(banco.linhas).toHaveLength(0);
  });

  it('recusa do outro módulo vira "pulada" com o motivo; erro inesperado vira "falhou"', async () => {
    configurar([gatilho([tarefa(), mensagem()])]);
    crm.criarTarefa.mockRejectedValue(new TypeError('boom'));

    atendimento.enviarTemplateAutomatico.mockResolvedValue({
      enviado: false,
      motivo: 'sem_conversa',
      conversaId: null,
      mensagemId: null,
      janelaAberta: null,
    });

    await tratarEventoDoCrm(evento(), { tenantId });

    expect(estados()).toEqual([
      ['criar_tarefa', E.FALHOU, MOTIVOS.ERRO],
      ['enviar_template', E.PULADA, 'sem_conversa'],
    ]);
  });

  it('"Pede minha aprovação": espera, o DONO aprova uma vez só e a ação roda', async () => {
    configurar([gatilho([mensagem({ autonomia: AUTONOMIAS.APROVACAO })])]);

    await tratarEventoDoCrm(evento(), { tenantId });

    expect(estados()).toEqual([['enviar_template', E.AGUARDANDO_APROVACAO, null]]);
    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();

    const ator = { tenantId, usuarioId: dono, papel: 'DONO', origem: 'usuario' };
    const aprovada = await aprovarExecucao(ator, banco.linhas[0].id);

    expect(aprovada.estado).toBe(E.EXECUTADA);
    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(1);

    await expect(aprovarExecucao(ator, banco.linhas[0].id)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });

  it('aprovação vencida é descartada; descartar não roda nada', async () => {
    configurar([
      gatilho([
        tarefa({ autonomia: AUTONOMIAS.APROVACAO }),
        tarefa({ autonomia: AUTONOMIAS.APROVACAO }),
      ]),
    ]);

    await tratarEventoDoCrm(evento(), { tenantId });

    const ator = { tenantId, usuarioId: dono, papel: 'DONO', origem: 'usuario' };
    const depois = new Date(Date.now() + TRAVAS.APROVACAO_MS + TRAVAS.LACO_MS);

    await expect(
      aprovarExecucao(ator, banco.linhas[0].id, { agora: depois }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });

    expect(banco.linhas[0]).toMatchObject({
      estado: E.DESCARTADA,
      motivo: MOTIVOS.APROVACAO_VENCIDA,
    });

    expect((await descartarExecucao(ator, banco.linhas[1].id)).estado).toBe(E.DESCARTADA);
    expect(crm.criarTarefa).not.toHaveBeenCalled();
  });
});
