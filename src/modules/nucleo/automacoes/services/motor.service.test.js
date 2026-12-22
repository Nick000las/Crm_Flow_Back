import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  AUTONOMIAS,
  ESTADOS_DA_EXECUCAO as E,
  MOTIVOS,
  NOVA_TENTATIVA,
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
  etapasAbertasDaPessoa: vi.fn(),
  dataDoCampoDaPessoa: vi.fn(),
}));
const atendimento = vi.hoisted(() => ({
  enviarTemplateAutomatico: vi.fn(),
  pessoaComContatoBloqueado: vi.fn(),
  listarConversasSemResposta: vi.fn(),
  situacaoDaConversaSemResposta: vi.fn(),
  ultimasMensagensDoCliente: vi.fn(async () => []),
  proximaAberturaDoAtendimento: vi.fn(async () => null),
}));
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
      quando: dados.quando ?? 'entrou_na_etapa',
      estado: dados.estado ?? E.PROCESSANDO,
      executarEm: dados.executarEm ?? null,
      contexto: dados.contexto ?? {},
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
  descartarAgendadasDoNegocio: vi.fn(async (_tenantId, oportunidadeId, motivo) => {
    const alvo = banco.linhas.filter(
      (linha) => linha.oportunidadeId === oportunidadeId && linha.estado === E.AGENDADA,
    );

    alvo.forEach((linha) => Object.assign(linha, { estado: E.DESCARTADA, motivo }));

    return alvo.length;
  }),
  listarAgendadasVencidas: vi.fn(async (_tenantId, { agora }) =>
    banco.linhas.filter((linha) => linha.estado === E.AGENDADA && linha.executarEm <= agora),
  ),
  contarRodadasDeFollowUp: vi.fn(
    async (_tenantId, { gatilhoId, pessoaId: dela, desde }) =>
      new Set(
        banco.linhas
          .filter(
            (linha) =>
              linha.gatilhoId === gatilhoId &&
              linha.pessoaId === dela &&
              linha.quando === 'sem_resposta' &&
              linha.criadaEm > desde &&
              [E.PROCESSANDO, E.EXECUTADA, E.AGUARDANDO_APROVACAO, E.FALHOU].includes(linha.estado),
          )
          .map((linha) => linha.eventoId),
      ).size,
  ),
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

const { aprovarExecucao, decidir, descartarExecucao, tratarEventoDoCrm } =
  await import('./motor.service.js');
const { executarAgendadas, seguirLeadsSemResposta } = await import('./tempo.service.js');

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
    crm.etapasAbertasDaPessoa.mockResolvedValue([]);
    atendimento.listarConversasSemResposta.mockResolvedValue([]);
    atendimento.situacaoDaConversaSemResposta.mockResolvedValue('sem_resposta');
    atendimento.pessoaComContatoBloqueado.mockResolvedValue(false);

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

  it('contato bloqueado pela equipe: nem tarefa nem mensagem; as duas ficam puladas pelo mesmo motivo', async () => {
    configurar([gatilho([tarefa(), mensagem()])]);
    atendimento.pessoaComContatoBloqueado.mockResolvedValue(true);

    await tratarEventoDoCrm(evento(), { tenantId });

    expect(atendimento.pessoaComContatoBloqueado).toHaveBeenCalledWith(tenantId, pessoaId);
    expect(crm.criarTarefa).not.toHaveBeenCalled();
    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();

    expect(estados()).toEqual([
      ['criar_tarefa', E.PULADA, MOTIVOS.CONTATO_BLOQUEADO],
      ['enviar_template', E.PULADA, MOTIVOS.CONTATO_BLOQUEADO],
    ]);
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

const DIAS = 86_400_000;
const HORAS = 3_600_000;
const SETE_DIAS = 7;
const DOIS_DIAS = 2;
const TRES_HORAS = 3;
const QUATRO_HORAS = 4;
const VINTE_HORAS = 20;
const LIMITE_FOLGADO = 5;
const TRES_RODADAS = 3;
const QUATRO_RODADAS = 4;
const UM_SEGUNDO = 1000;
const OUTRA_ETAPA_DO_FUNIL = 'ganho';
const oportunidadeId = randomUUID();

const eventoDeGanho = () => ({
  ...evento(),
  tipo: 'deal.won',
  entidade: { tipo: 'deal', id: oportunidadeId },
  chaves: {
    leadId: pessoaId,
    pipelineId: funil,
    status: OUTRA_ETAPA_DO_FUNIL,
    statusAnterior: 'proposta',
  },
});

const gatilhoDeGanho = (acoes, dias = SETE_DIAS) => ({
  id: randomUUID(),
  pipelineId: funil,
  etapa: OUTRA_ETAPA_DO_FUNIL,
  quando: 'ganho',
  espera: { quantidade: dias, unidade: 'dias' },
  acoes,
});

describe('pós-venda: a ação sai X dias depois do ganho (S2-F02)', () => {
  const ganhoEm = new Date('2026-12-16T12:00:00Z');
  const vence = new Date(ganhoEm.getTime() + SETE_DIAS * DIAS);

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
    crm.etapasAbertasDaPessoa.mockResolvedValue([]);

    atendimento.enviarTemplateAutomatico.mockResolvedValue({
      enviado: true,
      motivo: null,
      conversaId: 'c1',
      mensagemId: 'm1',
      janelaAberta: false,
    });
  });

  it('o ganho só agenda; a mensagem sai quando passam os X dias, não antes', async () => {
    configurar([gatilhoDeGanho([tarefa(), mensagem()])]);

    await tratarEventoDoCrm(eventoDeGanho(), { tenantId }, { agora: ganhoEm });

    expect(estados()).toEqual([
      ['criar_tarefa', E.AGENDADA, null],
      ['enviar_template', E.AGENDADA, null],
    ]);

    expect(banco.linhas[0].executarEm).toEqual(vence);
    expect(banco.linhas[0].quando).toBe('ganho');

    expect(await executarAgendadas(tenantId, { agora: new Date(vence.getTime() - HORAS) })).toBe(0);
    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();

    expect(await executarAgendadas(tenantId, { agora: new Date(vence.getTime() + HORAS) })).toBe(
      DUAS_ACOES,
    );

    expect(estados()).toEqual([
      ['criar_tarefa', E.EXECUTADA, null],
      ['enviar_template', E.EXECUTADA, null],
    ]);

    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(1);

    // Rodar de novo não repete (a linha já saiu de "agendada").
    expect(await executarAgendadas(tenantId, { agora: new Date(vence.getTime() + DIAS) })).toBe(0);
    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(1);
  });

  it('o mesmo evento de ganho entregue duas vezes agenda uma vez só', async () => {
    configurar([gatilhoDeGanho([mensagem()])]);

    const ganho = eventoDeGanho();

    await tratarEventoDoCrm(ganho, { tenantId }, { agora: ganhoEm });
    await tratarEventoDoCrm(ganho, { tenantId }, { agora: ganhoEm });

    expect(banco.linhas).toHaveLength(1);
  });

  it('só o gatilho "ganho" do funil e da etapa de ganho agenda; a entrada comum não', async () => {
    configurar([
      gatilhoDeGanho([mensagem()]),
      { ...gatilhoDeGanho([mensagem()]), etapa: 'outra_de_ganho' },
      { ...gatilhoDeGanho([mensagem()]), pipelineId: randomUUID() },
      { ...gatilhoDeGanho([mensagem()]), ativo: false },
    ]);

    await tratarEventoDoCrm(eventoDeGanho(), { tenantId }, { agora: ganhoEm });

    expect(banco.linhas).toHaveLength(1);

    // Evento que não é de ganho (mesma etapa por outro caminho): não agenda.
    await tratarEventoDoCrm(
      { ...eventoDeGanho(), tipo: 'deal.status_changed' },
      { tenantId },
      { agora: ganhoEm },
    );

    expect(banco.linhas).toHaveLength(1);
  });

  it('reabrir o negócio antes de vencer descarta o que estava agendado', async () => {
    configurar([gatilhoDeGanho([mensagem()])]);

    await tratarEventoDoCrm(eventoDeGanho(), { tenantId }, { agora: ganhoEm });

    await tratarEventoDoCrm(
      {
        ...evento(),
        tipo: 'deal.reopened',
        entidade: { tipo: 'deal', id: oportunidadeId },
        chaves: {
          leadId: pessoaId,
          pipelineId: funil,
          status: 'proposta',
          statusAnterior: 'ganho',
        },
      },
      { tenantId },
      { agora: ganhoEm },
    );

    expect(estados()).toEqual([['enviar_template', E.DESCARTADA, MOTIVOS.REABERTA]]);
    expect(await executarAgendadas(tenantId, { agora: new Date(vence.getTime() + DIAS) })).toBe(0);
    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();
  });

  it('negócio reaberto sem o evento chegar ainda: a conferência no vencimento segura', async () => {
    configurar([gatilhoDeGanho([mensagem()])]);
    await tratarEventoDoCrm(eventoDeGanho(), { tenantId }, { agora: ganhoEm });

    crm.etapasAbertasDaPessoa.mockResolvedValue([
      { oportunidadeId, pipelineId: funil, etapa: 'proposta' },
    ]);

    await executarAgendadas(tenantId, { agora: new Date(vence.getTime() + HORAS) });

    expect(estados()).toEqual([['enviar_template', E.PULADA, MOTIVOS.REABERTA]]);
    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();
  });

  it('gatilho desligado ou apagado na espera: não sai', async () => {
    configurar([gatilhoDeGanho([mensagem()])]);
    await tratarEventoDoCrm(eventoDeGanho(), { tenantId }, { agora: ganhoEm });

    configurar([]);
    await executarAgendadas(tenantId, { agora: new Date(vence.getTime() + HORAS) });

    expect(estados()).toEqual([['enviar_template', E.PULADA, MOTIVOS.GATILHO_DESLIGADO]]);
  });

  it('opt-out e limite por pessoa por dia valem no vencimento', async () => {
    configurar([gatilhoDeGanho([mensagem()])]);
    await tratarEventoDoCrm(eventoDeGanho(), { tenantId }, { agora: ganhoEm });

    crm.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });
    await executarAgendadas(tenantId, { agora: new Date(vence.getTime() + HORAS) });

    expect(estados()).toEqual([['enviar_template', E.PULADA, MOTIVOS.OPT_OUT]]);
    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();
  });

  it('sem responsável (o DONO saiu): a ação é pulada, não roda', async () => {
    configurar([gatilhoDeGanho([tarefa()])]);
    await tratarEventoDoCrm(eventoDeGanho(), { tenantId }, { agora: ganhoEm });

    banco.usuario = { id: dono, papel: 'DONO', ativo: false };
    await executarAgendadas(tenantId, { agora: new Date(vence.getTime() + HORAS) });

    expect(estados()).toEqual([['criar_tarefa', E.PULADA, MOTIVOS.SEM_RESPONSAVEL]]);
    expect(crm.criarTarefa).not.toHaveBeenCalled();
  });

  it('"Pede minha aprovação": espera o dono; o prazo de 72 h conta do vencimento, não do ganho', async () => {
    configurar([gatilhoDeGanho([mensagem({ autonomia: AUTONOMIAS.APROVACAO })])]);
    await tratarEventoDoCrm(eventoDeGanho(), { tenantId }, { agora: ganhoEm });
    await executarAgendadas(tenantId, { agora: new Date(vence.getTime() + HORAS) });

    expect(estados()).toEqual([['enviar_template', E.AGUARDANDO_APROVACAO, null]]);
    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();

    const ator = { tenantId, usuarioId: dono, papel: 'DONO', origem: 'usuario' };
    const dezDiasDepoisDoGanho = new Date(ganhoEm.getTime() + (SETE_DIAS + DOIS_DIAS) * DIAS);
    const aprovada = await aprovarExecucao(ator, banco.linhas[0].id, {
      agora: dezDiasDepoisDoGanho,
    });

    expect(aprovada.estado).toBe(E.EXECUTADA);
  });

  it('"Nunca faz" não agenda', async () => {
    configurar([gatilhoDeGanho([mensagem({ autonomia: AUTONOMIAS.DESLIGADO })])]);
    await tratarEventoDoCrm(eventoDeGanho(), { tenantId }, { agora: ganhoEm });

    expect(banco.linhas).toEqual([]);
  });
});

describe('follow-up de lead que parou de responder (S2-F03)', () => {
  const agora = new Date('2026-12-16T12:00:00Z');
  const ultimaEntradaEm = new Date(agora.getTime() - VINTE_HORAS * HORAS);
  const conversaId = randomUUID();
  let mensagemNumero = 0;

  const conversa = (extra = {}) => {
    mensagemNumero += 1;

    return {
      conversaId,
      pessoaId,
      ultimaMensagemId: `msg-${mensagemNumero}`,
      ultimaMensagemEm: new Date(agora.getTime() - QUATRO_HORAS * HORAS),
      ultimaEntradaEm,
      ...extra,
    };
  };

  const gatilhoSemResposta = (extra = {}) => ({
    id: randomUUID(),
    pipelineId: funil,
    etapa: 'proposta',
    quando: 'sem_resposta',
    espera: { quantidade: TRES_HORAS, unidade: 'horas' },
    acoes: [mensagem()],
    ...extra,
  });

  const noFunil = [{ oportunidadeId, pipelineId: funil, etapa: 'proposta' }];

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
    crm.etapasAbertasDaPessoa.mockResolvedValue(noFunil);
    atendimento.situacaoDaConversaSemResposta.mockResolvedValue('sem_resposta');

    atendimento.enviarTemplateAutomatico.mockResolvedValue({
      enviado: true,
      motivo: null,
      conversaId: 'c1',
      mensagemId: 'm1',
      janelaAberta: false,
    });
  });

  it('manda o template depois do silêncio (janela de 24 h fechada: só template) e olha a janela certa', async () => {
    configurar([gatilhoSemResposta()]);
    atendimento.listarConversasSemResposta.mockResolvedValue([conversa()]);

    expect(await seguirLeadsSemResposta(tenantId, { agora })).toBe(1);

    expect(estados()).toEqual([['enviar_template', E.EXECUTADA, null]]);
    expect(banco.linhas[0].quando).toBe('sem_resposta');
    expect(banco.linhas[0].eventoId).toMatch(/^sr:msg-/u);
    expect(banco.linhas[0].resultado).toMatchObject({ janelaAberta: false });
    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(1);

    const { desde, ate, limite } = atendimento.listarConversasSemResposta.mock.calls[0][1];

    expect(ate).toEqual(new Date(agora.getTime() - TRES_HORAS * HORAS));
    expect(desde.getTime()).toBeLessThan(ate.getTime());
    expect(limite).toBeGreaterThan(0);
  });

  it('varredura repetida sobre a mesma mensagem sem resposta não manda de novo', async () => {
    configurar([gatilhoSemResposta()]);

    const mesma = conversa();

    atendimento.listarConversasSemResposta.mockResolvedValue([mesma]);

    await seguirLeadsSemResposta(tenantId, { agora });
    await seguirLeadsSemResposta(tenantId, { agora });
    await seguirLeadsSemResposta(tenantId, { agora });

    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(1);
    expect(banco.linhas).toHaveLength(1);
  });

  it('para no máximo de follow-ups (padrão 2) e a conta zera quando o cliente responde', async () => {
    // Limite diário folgado: aqui quem segura é o máximo de follow-ups.
    configurar([gatilhoSemResposta()], { mensagensPorPessoaPorDia: LIMITE_FOLGADO });

    for (let rodada = 0; rodada < QUATRO_RODADAS; rodada += 1) {
      atendimento.listarConversasSemResposta.mockResolvedValue([conversa()]);
      await seguirLeadsSemResposta(tenantId, { agora });
    }

    // A 3ª e a 4ª mensagens do lead sem resposta não geram follow-up: o máximo é 2.
    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(DOIS_DIAS);

    // O cliente respondeu (a última mensagem dele é posterior aos follow-ups) e calou de novo.
    atendimento.listarConversasSemResposta.mockResolvedValue([
      conversa({ ultimaEntradaEm: new Date(Date.now() + UM_SEGUNDO) }),
    ]);

    await seguirLeadsSemResposta(tenantId, { agora });

    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(DOIS_DIAS + 1);
  });

  it('o máximo é configurável por gatilho', async () => {
    configurar([gatilhoSemResposta({ maximoDeFollowUps: 1 })]);

    for (let rodada = 0; rodada < TRES_RODADAS; rodada += 1) {
      atendimento.listarConversasSemResposta.mockResolvedValue([conversa()]);
      await seguirLeadsSemResposta(tenantId, { agora });
    }

    expect(atendimento.enviarTemplateAutomatico).toHaveBeenCalledTimes(1);
  });

  it('o cliente respondeu no meio: não sai, nem se o dono aprovar depois', async () => {
    configurar([gatilhoSemResposta({ acoes: [mensagem({ autonomia: AUTONOMIAS.APROVACAO })] })]);
    atendimento.listarConversasSemResposta.mockResolvedValue([conversa()]);

    await seguirLeadsSemResposta(tenantId, { agora });

    expect(estados()).toEqual([['enviar_template', E.AGUARDANDO_APROVACAO, null]]);

    atendimento.situacaoDaConversaSemResposta.mockResolvedValue('cliente_respondeu');

    const ator = { tenantId, usuarioId: dono, papel: 'DONO', origem: 'usuario' };
    const decidida = await aprovarExecucao(ator, banco.linhas[0].id, { agora });

    expect(decidida).toMatchObject({ estado: E.PULADA, motivo: MOTIVOS.CLIENTE_RESPONDEU });
    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();
  });

  it('a conversa andou (um atendente falou) entre o silêncio e o envio: não sai', async () => {
    configurar([gatilhoSemResposta()]);
    atendimento.listarConversasSemResposta.mockResolvedValue([conversa()]);
    atendimento.situacaoDaConversaSemResposta.mockResolvedValue('conversa_andou');

    await seguirLeadsSemResposta(tenantId, { agora });

    expect(estados()).toEqual([['enviar_template', E.PULADA, MOTIVOS.CONVERSA_ANDOU]]);
    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();
  });

  it('o negócio não está na etapa do gatilho: nem cria linha', async () => {
    configurar([gatilhoSemResposta()]);
    atendimento.listarConversasSemResposta.mockResolvedValue([conversa()]);

    crm.etapasAbertasDaPessoa.mockResolvedValue([
      { oportunidadeId, pipelineId: funil, etapa: 'negociacao' },
    ]);

    expect(await seguirLeadsSemResposta(tenantId, { agora })).toBe(0);
    expect(banco.linhas).toEqual([]);
  });

  it('opt-out e limite por pessoa por dia valem; a tarefa não é mensagem e segue', async () => {
    configurar([gatilhoSemResposta({ acoes: [tarefa(), mensagem()] })]);
    atendimento.listarConversasSemResposta.mockResolvedValue([conversa()]);
    crm.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

    await seguirLeadsSemResposta(tenantId, { agora });

    expect(estados()).toEqual([
      ['criar_tarefa', E.EXECUTADA, null],
      ['enviar_template', E.PULADA, MOTIVOS.OPT_OUT],
    ]);

    expect(atendimento.enviarTemplateAutomatico).not.toHaveBeenCalled();
  });

  it('só gatilhos "sem resposta" ativos varrem; sem gatilho nem consulta o atendimento', async () => {
    configurar([gatilhoSemResposta({ ativo: false }), gatilhoDeGanho([mensagem()])]);

    expect(await seguirLeadsSemResposta(tenantId, { agora })).toBe(0);
    expect(atendimento.listarConversasSemResposta).not.toHaveBeenCalled();
  });
});

describe('nova tentativa dos gatilhos por tempo (S3-F06)', () => {
  const HORA = 3_600_000;
  const DIA = NOVA_TENTATIVA.ESPERA_MS;
  const GATILHO = randomUUID();
  const LIMITE = TRAVAS.MENSAGENS_POR_PESSOA_PADRAO;
  const ULTIMA = NOVA_TENTATIVA.MAXIMO;
  const PENULTIMA = ULTIMA - 1;
  const linha = (extra = {}) => ({
    id: randomUUID(),
    quando: 'ganho',
    gatilhoId: GATILHO,
    pessoaId,
    acaoTipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE,
    acao: mensagem(),
    contexto: {},
    resultado: {},
    criadaEm: new Date(),
    ...extra,
  });
  const agora = new Date();
  const ator = { tenantId, usuarioId: dono, papel: 'DONO', origem: 'sistema' };
  const rodar = (alvo, aprovada = false) =>
    decidir(tenantId, alvo, { ator, limite: LIMITE, agora, aprovada });

  beforeEach(() => {
    vi.clearAllMocks();
    banco.linhas = [];

    configurar([
      {
        ...gatilho([mensagem()]),
        id: GATILHO,
        ativo: true,
        quando: 'ganho',
        espera: { quantidade: 1, unidade: 'dias' },
      },
    ]);

    crm.podeReceberMarketing.mockResolvedValue({ permitido: true, motivo: null });
    crm.etapasAbertasDaPessoa.mockResolvedValue([]);
    atendimento.pessoaComContatoBloqueado.mockResolvedValue(false);
    atendimento.proximaAberturaDoAtendimento.mockResolvedValue(null);
  });

  it.each(['numero_pausado', 'template_nao_aprovado'])(
    '%s: volta a agendada para o dia seguinte',
    async (motivo) => {
      atendimento.enviarTemplateAutomatico.mockResolvedValue({ enviado: false, motivo });

      expect(await rodar(linha())).toMatchObject({
        estado: E.AGENDADA,
        motivo,
        executarEm: new Date(agora.getTime() + DIA),
        resultado: { tentativas: 1 },
      });
    },
  );

  it('na terceira tentativa fica pulada; aprovada à mão e gatilho de etapa não reagendam', async () => {
    atendimento.enviarTemplateAutomatico.mockResolvedValue({
      enviado: false,
      motivo: 'numero_pausado',
    });

    expect(await rodar(linha({ resultado: { tentativas: PENULTIMA } }))).toMatchObject({
      estado: E.PULADA,
      resultado: { tentativas: ULTIMA },
    });

    expect(await rodar(linha(), true)).toMatchObject({ estado: E.PULADA });
    expect(await rodar(linha({ quando: 'entrou_na_etapa' }))).toMatchObject({ estado: E.PULADA });
  });

  it('opt-out é definitivo; adiar por horário não perde a contagem', async () => {
    crm.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

    expect(await rodar(linha())).toEqual({ estado: E.PULADA, motivo: MOTIVOS.OPT_OUT });

    crm.podeReceberMarketing.mockResolvedValue({ permitido: true, motivo: null });

    const abre = new Date(agora.getTime() + HORA);

    atendimento.proximaAberturaDoAtendimento.mockResolvedValue(abre);

    expect(await rodar(linha({ resultado: { tentativas: 1 } }))).toMatchObject({
      estado: E.AGENDADA,
      motivo: MOTIVOS.FORA_DO_HORARIO,
      executarEm: abre,
      resultado: { tentativas: 1 },
    });
  });
});
