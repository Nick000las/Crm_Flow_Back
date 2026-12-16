/**
 * @file O motor dos gatilhos de etapa (S2-F01, C15 v1): o handler do consumidor do C1 (o negócio
 * entrou numa etapa → as ações dos gatilhos dela), a execução de cada ação com as travas de
 * segurança (teste 10) e a aprovação das ações em "Pede minha aprovação".
 *
 * Travas, na ordem: idempotência (uma execução por evento, gatilho e ação: a linha nasce antes da
 * ação, então a ação roda no máximo uma vez), alguém responde (o DONO ativo que salvou a
 * configuração), anti-laço (o mesmo gatilho no mesmo negócio no máximo uma vez a cada 30 min),
 * cascata (no máximo 12 ações por negócio por hora) e, para mensagem, opt-out (de qualquer
 * categoria: mensagem automática nunca vai para quem pediu para sair), pessoa arquivada ou
 * anonimizada e o limite de mensagens automáticas por pessoa em 24 h. A janela de 24 h da Meta é
 * respeitada pelo tipo da ação: automação só manda TEMPLATE aprovado (a saída permitida fora da
 * janela), pelo envio do C9.
 * @layer service
 */
import { obterConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarExecucao,
  buscarUsuario,
  contarExecucoesDoNegocio,
  contarMensagensDaPessoa,
  descartarAgendadasDoNegocio,
  gatilhoRodouNoNegocio,
  listarExecucoes as listarExecucoesGravadas,
  mudarEstadoDaExecucao,
  reservarExecucao,
} from '../adapters/execucoes.repository.js';
import {
  AUTONOMIAS,
  CHAVE_DOS_GATILHOS,
  DEPENDENCIAS,
  ESTADOS_DA_EXECUCAO as E,
  MENSAGENS,
  MODULO_AUTOMACOES,
  MOTIVOS,
  PREFIXO_DO_LOG,
  QUANDO,
  TIPOS_DE_ACAO,
  TRAVAS,
} from '../constants.js';
import {
  chaveDaTarefa,
  classificarErro,
  configuracaoDoValor,
  ehGanho,
  ehReabertura,
  entradaNaEtapa,
  gatilhosDaEntrada,
  gatilhosDeGanho,
  instanteDaAcaoDoGanho,
  motivoDaSituacao,
  motivoDeNaoReceber,
  prazoDaTarefa,
} from './regras.js';

/**
 * @typedef {import('../adapters/execucoes.repository.js').LinhaDaExecucao} Linha
 * @typedef {{ tenantId: string, usuarioId: string, papel: string, origem: string }} Ator
 * @typedef {{ estado: string, motivo?: string | null, resultado?: object }} Desfecho
 * @typedef {{ agora?: Date }} Opcoes
 */

/** @param {string} chave */
const api = (chave) => /** @type {any} */ (obterApiPublica(chave));

/**
 * Quem responde pela automação: o usuário que salvou a configuração, se ainda é DONO ativo. A
 * ação roda com as permissões dele, como sistema (não é o bot: serve ao CRM mesmo sem bot).
 *
 * @param {string} tenantId
 * @param {string | null} usuarioId
 * @returns {Promise<Ator | null>}
 */
export async function responsavelPelaAutomacao(tenantId, usuarioId) {
  if (!usuarioId) {
    return null;
  }

  const usuario = await buscarUsuario(tenantId, usuarioId);

  return usuario?.ativo && usuario.papel === ROLES.DONO
    ? { tenantId, usuarioId: usuario.id, papel: usuario.papel, origem: 'sistema' }
    : null;
}

/**
 * O gatilho por tempo ainda vale quando a ação vai rodar? Confere o que mudou desde que ele
 * olhou: o gatilho foi desligado ou removido; o negócio ganho foi reaberto; o cliente respondeu
 * (ou a conversa andou) desde o silêncio visto; o negócio saiu da etapa do follow-up. `null` =
 * pode seguir. Vale também na aprovação (dias depois): o cliente que respondeu no meio nunca
 * recebe o follow-up.
 *
 * @param {string} tenantId
 * @param {Linha} linha
 * @returns {Promise<string | null>}
 */
async function travaDoContexto(tenantId, linha) {
  if (linha.quando === QUANDO.ENTROU_NA_ETAPA || !linha.pessoaId) {
    return null;
  }

  const { valor } = await configuracaoDoTenant(tenantId);
  const gatilho = valor.gatilhos.find((item) => item.id === linha.gatilhoId);

  if (!gatilho?.ativo) {
    return MOTIVOS.GATILHO_DESLIGADO;
  }

  const abertas = await api(DEPENDENCIAS.CRM).etapasAbertasDaPessoa(tenantId, linha.pessoaId);

  if (linha.quando === QUANDO.GANHO) {
    return abertas.some((item) => item.oportunidadeId === linha.oportunidadeId)
      ? MOTIVOS.REABERTA
      : null;
  }

  const contexto = /** @type {{ conversaId?: string, ultimaMensagemId?: string }} */ (
    linha.contexto ?? {}
  );
  const situacao = await api(DEPENDENCIAS.ATENDIMENTO).situacaoDaConversaSemResposta(tenantId, {
    conversaId: contexto.conversaId,
    ultimaMensagemId: contexto.ultimaMensagemId,
  });
  const motivo = motivoDaSituacao(situacao);

  if (motivo) {
    return motivo;
  }

  return abertas.some((item) => item.pipelineId === linha.pipelineId && item.etapa === linha.etapa)
    ? null
    : MOTIVOS.SAIU_DA_ETAPA;
}

/**
 * Anti-laço e cascata. `null` = pode seguir.
 *
 * @param {string} tenantId
 * @param {Linha} linha
 * @param {Date} agora
 * @returns {Promise<string | null>}
 */
async function travaDoNegocio(tenantId, linha, agora) {
  if (!linha.oportunidadeId) {
    return null;
  }

  const rodou = await gatilhoRodouNoNegocio(tenantId, {
    gatilhoId: linha.gatilhoId,
    oportunidadeId: linha.oportunidadeId,
    desde: new Date(agora.getTime() - TRAVAS.LACO_MS),
    excetoEvento: linha.eventoId,
  });

  if (rodou) {
    return MOTIVOS.LACO;
  }

  const total = await contarExecucoesDoNegocio(tenantId, {
    oportunidadeId: linha.oportunidadeId,
    desde: new Date(agora.getTime() - TRAVAS.CASCATA_JANELA_MS),
  });

  return total > TRAVAS.CASCATA_POR_HORA ? MOTIVOS.CASCATA : null;
}

/**
 * Mensagem automática: a pessoa pode receber (opt-out de qualquer categoria, arquivada,
 * anonimizada) e não passou do limite em 24 h. `null` = pode mandar.
 *
 * @param {string} tenantId
 * @param {Linha} linha
 * @param {{ limite: number, agora: Date }} contexto
 * @returns {Promise<string | null>}
 */
async function travaDaMensagem(tenantId, linha, { limite, agora }) {
  if (!linha.pessoaId) {
    return MOTIVOS.SEM_PESSOA;
  }

  const { permitido, motivo } = await api(DEPENDENCIAS.CRM).podeReceberMarketing(
    tenantId,
    linha.pessoaId,
  );

  if (!permitido) {
    return motivoDeNaoReceber(motivo);
  }

  const enviadas = await contarMensagensDaPessoa(tenantId, {
    pessoaId: linha.pessoaId,
    desde: new Date(agora.getTime() - TRAVAS.JANELA_DO_LIMITE_MS),
    excetoId: linha.id,
  });

  return enviadas >= Math.min(limite, TRAVAS.MENSAGENS_POR_PESSOA_TETO)
    ? MOTIVOS.LIMITE_DIARIO
    : null;
}

/**
 * Executa a ação gravada na linha, com o ator que responde por ela.
 *
 * @param {Ator} ator
 * @param {Linha} linha
 * @param {Date} agora
 * @returns {Promise<Desfecho>}
 */
async function executarAcao(ator, linha, agora) {
  const acao = /** @type {any} */ (linha.acao);

  if (linha.acaoTipo === TIPOS_DE_ACAO.CRIAR_TAREFA) {
    const { criada, tarefa } = await api(DEPENDENCIAS.CRM).criarTarefa(
      ator,
      /** @type {string} */ (linha.pessoaId),
      {
        titulo: acao.titulo,
        prazo: prazoDaTarefa(agora, acao.prazoEmDias ?? 0),
        notas: acao.notas ?? null,
        responsavelId: acao.responsavelId ?? null,
        oportunidadeId: linha.oportunidadeId,
        chave: chaveDaTarefa(linha.id),
      },
    );

    return { estado: E.EXECUTADA, resultado: { tarefaId: tarefa.id, criada } };
  }

  const envio = await api(DEPENDENCIAS.ATENDIMENTO).enviarTemplateAutomatico(ator, {
    pessoaId: linha.pessoaId,
    templateId: acao.templateId,
  });
  const resultado = {
    conversaId: envio.conversaId,
    mensagemId: envio.mensagemId,
    janelaAberta: envio.janelaAberta,
  };

  return envio.enviado
    ? { estado: E.EXECUTADA, resultado }
    : { estado: E.PULADA, motivo: envio.motivo ?? MOTIVOS.RECUSADA, resultado };
}

/**
 * As travas e a ação de uma linha já reservada (`processando`). Nunca lança: o erro vira o
 * desfecho (a linha já existe, e repetir o evento não repete a ação).
 *
 * @param {string} tenantId
 * @param {Linha} linha
 * @param {{ ator: Ator | null, limite: number, agora: Date, aprovada: boolean }} contexto
 * @returns {Promise<Desfecho>}
 */
export async function decidir(tenantId, linha, { ator, limite, agora, aprovada }) {
  try {
    if (!ator) {
      return { estado: E.PULADA, motivo: MOTIVOS.SEM_RESPONSAVEL };
    }

    const contexto = await travaDoContexto(tenantId, linha);

    if (contexto) {
      return { estado: E.PULADA, motivo: contexto };
    }

    const trava = aprovada ? null : await travaDoNegocio(tenantId, linha, agora);

    if (trava) {
      return { estado: E.PULADA, motivo: trava };
    }

    if (linha.acaoTipo === TIPOS_DE_ACAO.ENVIAR_TEMPLATE) {
      const impedimento = await travaDaMensagem(tenantId, linha, { limite, agora });

      if (impedimento) {
        return { estado: E.PULADA, motivo: impedimento };
      }
    }

    if (!aprovada && /** @type {any} */ (linha.acao).autonomia === AUTONOMIAS.APROVACAO) {
      return { estado: E.AGUARDANDO_APROVACAO };
    }

    return await executarAcao(ator, linha, agora);
  } catch (erro) {
    const { pulada, motivo, codigo } = classificarErro(erro);

    if (!pulada) {
      console.error(
        `${PREFIXO_DO_LOG} ação falhou: execução ${linha.id} (tenant ${tenantId}): ${codigo}`,
      );
    }

    return { estado: pulada ? E.PULADA : E.FALHOU, motivo, resultado: { erro: codigo } };
  }
}

/**
 * Grava o desfecho na linha (`processando` → final ou aguardando).
 *
 * @param {string} tenantId
 * @param {Linha} linha
 * @param {Desfecho} desfecho
 */
export function gravarDesfecho(tenantId, linha, desfecho) {
  return mudarEstadoDaExecucao(tenantId, linha.id, {
    deEstado: E.PROCESSANDO,
    estado: desfecho.estado,
    motivo: desfecho.motivo ?? null,
    resultado: desfecho.resultado ?? {},
    concluir: desfecho.estado !== E.AGUARDANDO_APROVACAO,
  });
}

/** A configuração do tenant e quem responde por ela. @param {string} tenantId */
export async function configuracaoDoTenant(tenantId) {
  const configuracao = await obterConfiguracao(tenantId, CHAVE_DOS_GATILHOS);

  return {
    valor: configuracaoDoValor(configuracao.valor),
    atualizadoPor: configuracao.atualizadoPor,
  };
}

/**
 * Handler do consumidor do C1 (`deal.*` do CRM): o negócio entrou numa etapa com gatilho ativo
 * → cada ação passa pelas travas e roda (ou espera aprovação). Erro ao ler a configuração sobe
 * (o C1 tenta de novo, e a trava de idempotência impede repetir o que já rodou).
 *
 * @param {import('#core/types/module.js').EventoCRM} evento
 * @param {{ tenantId: string }} ctx
 * @param {Opcoes} [opcoes]
 */
export async function tratarEventoDoCrm(evento, { tenantId }, opcoes = {}) {
  // Reabriu: o pós-venda que ainda esperava não faz mais sentido.
  if (ehReabertura(evento) && evento.entidade?.id) {
    await descartarAgendadasDoNegocio(tenantId, evento.entidade.id, MOTIVOS.REABERTA);
  }

  const entrada = entradaNaEtapa(/** @type {any} */ (evento));

  if (!entrada) {
    return;
  }

  const { valor, atualizadoPor } = await configuracaoDoTenant(tenantId);
  const doGanho = ehGanho(evento) ? gatilhosDeGanho(valor.gatilhos, entrada) : [];
  const alvos = gatilhosDaEntrada(valor.gatilhos, entrada);

  if (alvos.length + doGanho.length === 0 || !(await moduloAtivo(tenantId, MODULO_AUTOMACOES))) {
    return;
  }

  const agora = opcoes.agora ?? new Date();
  const ator = await responsavelPelaAutomacao(tenantId, atualizadoPor);

  // Pós-venda (S2-F02): a ação fica agendada para X depois do ganho; o worker a pega no vencimento.
  for (const { gatilho, acoes } of doGanho) {
    for (const { indice, acao } of acoes) {
      await reservarExecucao(tenantId, {
        ...dadosDaEntrada(evento, gatilho, indice, acao, entrada),
        quando: QUANDO.GANHO,
        estado: E.AGENDADA,
        executarEm: instanteDaAcaoDoGanho(gatilho, agora),
      });
    }
  }

  for (const { gatilho, acoes } of alvos) {
    for (const { indice, acao } of acoes) {
      const linha = await reservarExecucao(
        tenantId,
        dadosDaEntrada(evento, gatilho, indice, acao, entrada),
      );

      // Evento já entregue antes (at-least-once): nada roda de novo.
      if (!linha) {
        continue;
      }

      const desfecho = await decidir(tenantId, linha, {
        ator,
        limite: valor.mensagensPorPessoaPorDia,
        agora,
        aprovada: false,
      });

      await gravarDesfecho(tenantId, linha, desfecho);
    }
  }
}

/**
 * Os dados da linha de uma ação disparada por um evento do CRM.
 *
 * @param {{ id: string }} evento
 * @param {import('./regras.js').Gatilho} gatilho
 * @param {number} indice
 * @param {import('./regras.js').Acao} acao
 * @param {import('./regras.js').Entrada} entrada
 */
function dadosDaEntrada(evento, gatilho, indice, acao, entrada) {
  return {
    eventoId: evento.id,
    gatilhoId: gatilho.id,
    acaoIndice: indice,
    acaoTipo: acao.tipo,
    acao,
    pipelineId: entrada.pipelineId,
    etapa: entrada.etapa,
    oportunidadeId: entrada.oportunidadeId,
    pessoaId: entrada.pessoaId,
    autorDoMovimentoId: entrada.autorId,
  };
}

// ---------------------------------------------------------------------------
// Aprovação e histórico
// ---------------------------------------------------------------------------

/** O prazo conta do instante em que a ação podia rodar (agendada: o vencimento, não o ganho). @param {Linha} linha */
function venceEm(linha) {
  return new Date(new Date(linha.executarEm ?? linha.criadaEm).getTime() + TRAVAS.APROVACAO_MS);
}

/**
 * A linha como a tela vê (só ids e códigos).
 *
 * @param {Linha} linha
 */
function paraTela(linha) {
  return {
    id: linha.id,
    gatilhoId: linha.gatilhoId,
    acaoIndice: linha.acaoIndice,
    acaoTipo: linha.acaoTipo,
    acao: linha.acao,
    pipelineId: linha.pipelineId,
    etapa: linha.etapa,
    oportunidadeId: linha.oportunidadeId,
    pessoaId: linha.pessoaId,
    autorDoMovimentoId: linha.autorDoMovimentoId,
    quando: linha.quando,
    executarEm: linha.executarEm,
    estado: linha.estado,
    motivo: linha.motivo,
    resultado: linha.resultado,
    decididoPorId: linha.decididoPorId,
    decididoEm: linha.decididoEm,
    concluidaEm: linha.concluidaEm,
    criadaEm: linha.criadaEm,
    venceEm: linha.estado === E.AGUARDANDO_APROVACAO ? venceEm(linha) : null,
  };
}

/**
 * O histórico (auditoria) do tenant, os mais novos primeiro.
 *
 * @param {string} tenantId
 * @param {{ pipelineId?: string, estado?: string, limite: number }} consulta
 */
export async function listarExecucoes(tenantId, consulta) {
  return { itens: (await listarExecucoesGravadas(tenantId, consulta)).map(paraTela) };
}

/** @param {string} tenantId @param {string} id */
async function pendente(tenantId, id) {
  const linha = await buscarExecucao(tenantId, id);

  if (!linha || linha.estado !== E.AGUARDANDO_APROVACAO) {
    throw erroNaoEncontrado(MENSAGENS.EXECUCAO_NAO_ENCONTRADA);
  }

  return linha;
}

/**
 * O DONO aprova uma ação pendente: as travas da pessoa (opt-out, limite) são conferidas de novo
 * e a ação roda com ele como responsável. Vencida (72 h): descartada e 409. Aprovar duas vezes
 * não executa duas vezes (a linha só sai de `aguardando_aprovacao` uma vez).
 *
 * @param {Ator} ator
 * @param {string} id
 * @param {Opcoes} [opcoes]
 */
export async function aprovarExecucao(ator, id, opcoes = {}) {
  const { tenantId } = ator;
  const agora = opcoes.agora ?? new Date();
  const linha = await pendente(tenantId, id);

  if (agora > venceEm(linha)) {
    await mudarEstadoDaExecucao(tenantId, id, {
      deEstado: E.AGUARDANDO_APROVACAO,
      estado: E.DESCARTADA,
      motivo: MOTIVOS.APROVACAO_VENCIDA,
      decididoPorId: ator.usuarioId,
    });

    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: MENSAGENS.APROVACAO_VENCIDA,
      details: { motivo: MOTIVOS.APROVACAO_VENCIDA },
    });
  }

  const tomada = await mudarEstadoDaExecucao(tenantId, id, {
    deEstado: E.AGUARDANDO_APROVACAO,
    estado: E.PROCESSANDO,
    decididoPorId: ator.usuarioId,
    concluir: false,
  });

  if (!tomada) {
    throw erroNaoEncontrado(MENSAGENS.EXECUCAO_NAO_ENCONTRADA);
  }

  const { valor } = await configuracaoDoTenant(tenantId);
  const desfecho = await decidir(tenantId, tomada, {
    ator: { ...ator, origem: 'usuario' },
    limite: valor.mensagensPorPessoaPorDia,
    agora,
    aprovada: true,
  });

  return paraTela(/** @type {Linha} */ (await gravarDesfecho(tenantId, tomada, desfecho)));
}

/**
 * O DONO descarta uma ação pendente (nada roda).
 *
 * @param {Ator} ator
 * @param {string} id
 */
export async function descartarExecucao(ator, id) {
  const descartada = await mudarEstadoDaExecucao(ator.tenantId, id, {
    deEstado: E.AGUARDANDO_APROVACAO,
    estado: E.DESCARTADA,
    motivo: MOTIVOS.DESCARTADA_PELO_DONO,
    decididoPorId: ator.usuarioId,
  });

  if (!descartada) {
    throw erroNaoEncontrado(MENSAGENS.EXECUCAO_NAO_ENCONTRADA);
  }

  return paraTela(descartada);
}
