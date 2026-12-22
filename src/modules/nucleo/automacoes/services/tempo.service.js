/**
 * @file Os gatilhos por TEMPO do módulo `automacoes` (S2-F02 e S2-F03, C15 v2), a varredura do
 * worker (a cada minuto):
 *  - pós-venda: as ações agendadas no ganho que venceram (X dias depois) rodam agora, com as
 *    mesmas travas da entrada na etapa (anti-laço, cascata, opt-out, limite diário, autonomia);
 *  - follow-up: o lead que parou de responder (nossa mensagem foi a última, há X horas ou dias)
 *    ganha uma rodada de ações, no máximo N por lead e só enquanto o cliente não responde. Mensagem
 *    é sempre TEMPLATE aprovado (vale dentro e fora da janela de 24 h da Meta);
 *  - data (C15 v3): N dias antes ou depois da data de um campo da pessoa, uma vez por pessoa,
 *    campo e data, a partir das 9 h no fuso da empresa;
 *  - reativação (C15 v3): quem está há N dias sem conversar, com intervalo mínimo por pessoa e
 *    teto diário por gatilho.
 * Antes de tudo, a resposta do cliente descarta os passos pendentes dele (S3-D01).
 * Idempotência igual à da etapa: `evento_id` do follow-up = `sr:<última mensagem>`; o ganho usa o
 * evento do CRM. Um tenant com erro não segura os outros.
 * @layer service
 */
import { obterApiPublica } from '#core/registry/modules.js';
import { listarTenantsAtivosDoModulo, moduloAtivo } from '#core/tenant/module-access.js';
import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

import {
  contarReativacoes,
  contarRodadasDeFollowUp,
  descartarPendentesDaPessoa,
  listarAgendadasVencidas,
  listarPessoasComPendentes,
  mudarEstadoDaExecucao,
  reservarExecucao,
} from '../adapters/execucoes.repository.js';
import {
  DEPENDENCIAS,
  ESTADOS_DA_EXECUCAO as E,
  IMPEDIMENTOS_DO_TEMPLATE,
  MODULO_AUTOMACOES,
  MOTIVOS,
  PREFIXO_DO_LOG,
  QUANDO,
  TEMPO,
  TIPOS_DE_ACAO,
  VARREDURA,
} from '../constants.js';
import {
  configuracaoDoTenant,
  decidir,
  gravarDesfecho,
  responsavelPelaAutomacao,
  respostasDosClientes,
} from './motor.service.js';
import {
  dataAlvoDoCampo,
  dataEHoraNoFuso,
  esperaEmMs,
  eventoDaData,
  eventoDaReativacao,
  eventoDoFollowUp,
  gatilhosDoTipo,
  janelaDoSilencio,
} from './regras.js';

/** @param {string} chave */
const api = (chave) => /** @type {any} */ (obterApiPublica(chave));

/** O código do erro, nunca a mensagem. @param {unknown} erro */
const codigoDoErro = (erro) =>
  String(/** @type {any} */ (erro)?.code ?? /** @type {any} */ (erro)?.name ?? 'erro');

/**
 * Roda as ações agendadas que venceram. Cada linha é tomada de forma atômica
 * (`agendada` -> `processando`): dois workers nunca rodam a mesma.
 *
 * @param {string} tenantId
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<number>} quantas rodaram (ou foram puladas)
 */
export async function executarAgendadas(tenantId, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const vencidas = await listarAgendadasVencidas(tenantId, {
    agora,
    limite: VARREDURA.AGENDADAS_POR_RODADA,
  });

  if (vencidas.length === 0) {
    return 0;
  }

  const { valor, atualizadoPor } = await configuracaoDoTenant(tenantId);
  const ator = await responsavelPelaAutomacao(tenantId, atualizadoPor);
  let tratadas = 0;

  for (const vencida of vencidas) {
    const linha = await mudarEstadoDaExecucao(tenantId, vencida.id, {
      deEstado: E.AGENDADA,
      estado: E.PROCESSANDO,
      concluir: false,
    });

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
    tratadas += 1;
  }

  return tratadas;
}

/**
 * Follow-up de UM gatilho: as conversas em silêncio na janela dele, com negócio aberto na etapa,
 * abaixo do máximo de follow-ups da sequência. Cada uma ganha uma rodada (as ações do gatilho).
 *
 * @param {string} tenantId
 * @param {{ gatilho: import('./regras.js').Gatilho, acoes: { indice: number, acao: import('./regras.js').Acao }[] }} alvo
 * @param {{ ator: import('./motor.service.js').Ator | null, limite: number, agora: Date }} contexto
 * @returns {Promise<number>} rodadas criadas
 */
async function seguirGatilhoSemResposta(tenantId, { gatilho, acoes }, { ator, limite, agora }) {
  const { desde, ate } = janelaDoSilencio(gatilho, agora, VARREDURA.CAPTURA_MS);
  const conversas = await api(DEPENDENCIAS.ATENDIMENTO).listarConversasSemResposta(tenantId, {
    desde,
    ate,
    limite: VARREDURA.CONVERSAS_POR_GATILHO,
  });
  let rodadas = 0;

  for (const conversa of conversas) {
    const abertas = await api(DEPENDENCIAS.CRM).etapasAbertasDaPessoa(tenantId, conversa.pessoaId);
    const negocio = abertas.find(
      (item) => item.pipelineId === gatilho.pipelineId && item.etapa === gatilho.etapa,
    );

    if (!negocio) {
      continue;
    }

    // O máximo é por lead e por sequência: a resposta do cliente zera a conta.
    const feitas = await contarRodadasDeFollowUp(tenantId, {
      gatilhoId: gatilho.id,
      pessoaId: conversa.pessoaId,
      desde: conversa.ultimaEntradaEm,
    });

    if (feitas >= gatilho.maximoDeFollowUps) {
      continue;
    }

    let criou = false;

    for (const { indice, acao } of acoes) {
      const linha = await reservarExecucao(tenantId, {
        eventoId: eventoDoFollowUp(conversa.ultimaMensagemId),
        gatilhoId: gatilho.id,
        acaoIndice: indice,
        acaoTipo: acao.tipo,
        acao,
        pipelineId: gatilho.pipelineId,
        etapa: gatilho.etapa,
        oportunidadeId: negocio.oportunidadeId,
        pessoaId: conversa.pessoaId,
        autorDoMovimentoId: null,
        quando: QUANDO.SEM_RESPOSTA,
        contexto: {
          conversaId: conversa.conversaId,
          ultimaMensagemId: conversa.ultimaMensagemId,
        },
      });

      // Esta mensagem sem resposta já gerou a rodada antes (varredura repetida): nada de novo.
      if (!linha) {
        continue;
      }

      criou = true;

      await gravarDesfecho(
        tenantId,
        linha,
        await decidir(tenantId, linha, { ator, limite, agora, aprovada: false }),
      );
    }

    rodadas += criou ? 1 : 0;
  }

  return rodadas;
}

/**
 * Follow-up de um tenant: todos os gatilhos "sem resposta" ativos.
 *
 * @param {string} tenantId
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<number>} rodadas criadas
 */
export async function seguirLeadsSemResposta(tenantId, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const { valor, atualizadoPor } = await configuracaoDoTenant(tenantId);
  const alvos = gatilhosDoTipo(valor.gatilhos, QUANDO.SEM_RESPOSTA);

  if (alvos.length === 0) {
    return 0;
  }

  const ator = await responsavelPelaAutomacao(tenantId, atualizadoPor);
  let rodadas = 0;

  for (const alvo of alvos) {
    rodadas += await seguirGatilhoSemResposta(tenantId, alvo, {
      ator,
      limite: valor.mensagensPorPessoaPorDia,
      agora,
    });
  }

  return rodadas;
}

/**
 * S3-D01: quem respondeu não recebe mais nenhum passo pendente (agendado ou aguardando
 * aprovação) criado antes da resposta.
 *
 * @param {string} tenantId
 * @returns {Promise<number>} passos descartados
 */
export async function cancelarPassosDeQuemRespondeu(tenantId) {
  const pessoas = await listarPessoasComPendentes(tenantId);

  if (pessoas.length === 0) {
    return 0;
  }

  let descartadas = 0;

  for (const { pessoaId, em } of await respostasDosClientes(tenantId, pessoas)) {
    descartadas += await descartarPendentesDaPessoa(tenantId, {
      pessoaId,
      respondeuEm: new Date(em),
      motivo: MOTIVOS.CLIENTE_RESPONDEU,
    });
  }

  return descartadas;
}

/**
 * Uma pessoa num gatilho por data ou de reativação: reserva cada ação (a trava de idempotência),
 * decide e grava. Devolve se criou linha, se alguma não foi pulada e se o template esbarrou num
 * impedimento que vale para todos.
 *
 * @param {string} tenantId
 * @param {{ gatilho: import('./regras.js').Gatilho, acoes: { indice: number, acao: import('./regras.js').Acao }[] }} alvo
 * @param {{ eventoId: string, pessoaId: string, contexto: object }} pessoa
 * @param {{ ator: import('./motor.service.js').Ator | null, limite: number, agora: Date }} rodada
 */
async function dispararParaPessoa(tenantId, { gatilho, acoes }, pessoa, rodada) {
  let criou = false;
  let valeu = false;
  let impedida = false;

  for (const { indice, acao } of acoes) {
    const linha = await reservarExecucao(tenantId, {
      eventoId: pessoa.eventoId,
      gatilhoId: gatilho.id,
      acaoIndice: indice,
      acaoTipo: acao.tipo,
      acao,
      pipelineId: gatilho.pipelineId,
      etapa: gatilho.etapa,
      oportunidadeId: null,
      pessoaId: pessoa.pessoaId,
      autorDoMovimentoId: null,
      quando: gatilho.quando,
      contexto: pessoa.contexto,
    });

    // Já disparou (varredura repetida ou outro worker).
    if (!linha) {
      continue;
    }

    const desfecho = await decidir(tenantId, linha, { ...rodada, aprovada: false });

    await gravarDesfecho(tenantId, linha, desfecho);
    criou = true;
    valeu ||= desfecho.estado !== E.PULADA;
    impedida ||= IMPEDIMENTOS_DO_TEMPLATE.includes(desfecho.motivo ?? '');
  }

  return { criou, valeu, impedida };
}

/** Os gatilhos ligados de um tipo e o contexto da rodada, ou `null`. */
async function prepararRodada(tenantId, quando, agora) {
  const { valor, atualizadoPor } = await configuracaoDoTenant(tenantId);
  const alvos = gatilhosDoTipo(valor.gatilhos, quando);

  if (alvos.length === 0) {
    return null;
  }

  const ator = await responsavelPelaAutomacao(tenantId, atualizadoPor);

  return { alvos, rodada: { ator, limite: valor.mensagensPorPessoaPorDia, agora } };
}

/**
 * S3-D02: os gatilhos por data de um tenant.
 *
 * @param {string} tenantId
 * @param {{ agora?: Date, fusoHorario?: string }} [opcoes]
 * @returns {Promise<number>} pessoas disparadas
 */
export async function dispararPorData(tenantId, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const hoje = dataEHoraNoFuso(agora, opcoes.fusoHorario ?? FUSO_HORARIO_PADRAO);

  if (hoje.hora < VARREDURA.HORA_LOCAL_DAS_DATAS) {
    return 0;
  }

  const preparo = await prepararRodada(tenantId, QUANDO.DATA_DO_CAMPO, agora);
  let pessoas = 0;

  for (const alvo of preparo?.alvos ?? []) {
    const { gatilho } = alvo;
    const campo = /** @type {string} */ (gatilho.campo);
    const data = dataAlvoDoCampo(hoje.data, gatilho.espera?.quantidade ?? 0, gatilho.direcao ?? '');
    let apos = null;

    for (;;) {
      const pagina = await api(DEPENDENCIAS.CRM).listarPessoasPorData(tenantId, {
        campo,
        data,
        pipelineId: gatilho.pipelineId,
        etapa: gatilho.etapa || null,
        aposPessoaId: apos,
        limite: VARREDURA.PESSOAS_POR_PAGINA,
      });

      for (const pessoaId of pagina) {
        const { criou } = await dispararParaPessoa(
          tenantId,
          alvo,
          { eventoId: eventoDaData(pessoaId, campo, data), pessoaId, contexto: { campo, data } },
          preparo.rodada,
        );

        pessoas += criou ? 1 : 0;
      }

      if (pagina.length < VARREDURA.PESSOAS_POR_PAGINA) {
        break;
      }

      apos = pagina.at(-1);
    }
  }

  return pessoas;
}

/**
 * Algum template do gatilho não pode sair agora (número pausado, não aprovado)? Então a rodada
 * não reserva nada: a chave `re:<última mensagem>` só vale uma vez por silêncio.
 */
async function templateImpedido(tenantId, { acoes }) {
  for (const { acao } of acoes) {
    if (
      acao.tipo === TIPOS_DE_ACAO.ENVIAR_TEMPLATE &&
      (await api(DEPENDENCIAS.ATENDIMENTO).impedimentoDoTemplateAutomatico(
        tenantId,
        acao.templateId,
      ))
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Um gatilho de reativação: percorre quem está em silêncio (do mais recente para o mais antigo)
 * até o teto do dia.
 */
async function reativarGatilho(tenantId, alvo, rodada) {
  const { gatilho } = alvo;
  const { agora } = rodada;

  if (await templateImpedido(tenantId, alvo)) {
    return 0;
  }

  const ate = new Date(agora.getTime() - esperaEmMs(gatilho));
  let saldo =
    VARREDURA.REATIVACOES_POR_DIA -
    (await contarReativacoes(tenantId, {
      gatilhoId: gatilho.id,
      desde: new Date(agora.getTime() - TEMPO.MS_POR_DIA),
    }));
  let apos = null;
  let pessoas = 0;

  while (saldo > 0) {
    const pagina = await api(DEPENDENCIAS.ATENDIMENTO).listarPessoasSemInteracao(tenantId, {
      ate,
      apos,
      limite: VARREDURA.PESSOAS_POR_PAGINA,
    });

    if (pagina.length === 0) {
      break;
    }

    const noEscopo = new Set(
      await api(DEPENDENCIAS.CRM).filtrarPessoasSemInteracao(tenantId, {
        pipelineId: gatilho.pipelineId,
        etapa: gatilho.etapa || null,
        pessoaIds: pagina.map((item) => item.pessoaId),
        ate,
      }),
    );

    for (const item of pagina) {
      if (saldo <= 0 || !noEscopo.has(item.pessoaId)) {
        continue;
      }

      const recentes = await contarReativacoes(tenantId, {
        pessoaId: item.pessoaId,
        desde: new Date(agora.getTime() - gatilho.intervaloMinimoDias * TEMPO.MS_POR_DIA),
      });

      if (recentes > 0) {
        continue;
      }

      const { criou, valeu, impedida } = await dispararParaPessoa(
        tenantId,
        alvo,
        {
          eventoId: eventoDaReativacao(item.ultimaMensagemId),
          pessoaId: item.pessoaId,
          contexto: {
            conversaId: item.conversaId,
            ultimaMensagemId: item.ultimaMensagemId,
            intervaloMinimoDias: gatilho.intervaloMinimoDias,
          },
        },
        rodada,
      );

      pessoas += criou ? 1 : 0;
      saldo -= valeu ? 1 : 0;

      // O número pausou (ou o template caiu) no meio da rodada: o resto fica para depois.
      if (impedida) {
        return pessoas;
      }
    }

    if (pagina.length < VARREDURA.PESSOAS_POR_PAGINA) {
      break;
    }

    apos = pagina.at(-1);
  }

  return pessoas;
}

/**
 * S3-D03: a reativação de um tenant.
 *
 * @param {string} tenantId
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<number>} pessoas disparadas
 */
export async function reativarSemInteracao(tenantId, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const preparo = await prepararRodada(tenantId, QUANDO.SEM_INTERACAO, agora);
  let pessoas = 0;

  // Sem DONO que responda, tudo sairia pulado e gastaria a vez de cada pessoa.
  if (!preparo?.rodada.ator) {
    return pessoas;
  }

  for (const alvo of preparo.alvos) {
    pessoas += await reativarGatilho(tenantId, alvo, preparo.rodada);
  }

  return pessoas;
}

/**
 * A varredura do worker: para cada tenant com o módulo, quem respondeu (para a régua), o que
 * venceu, quem ficou em silêncio, as datas de hoje e a reativação.
 *
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ tenants: number, agendadas: number, followUps: number, datas: number,
 *   reativacoes: number, falhas: number }>}
 */
export async function varrerGatilhosPorTempo(opcoes = {}) {
  const resumo = { tenants: 0, agendadas: 0, followUps: 0, datas: 0, reativacoes: 0, falhas: 0 };

  for (const { tenantId, fusoHorario } of await listarTenantsAtivosDoModulo(MODULO_AUTOMACOES)) {
    try {
      if (!(await moduloAtivo(tenantId, MODULO_AUTOMACOES))) {
        continue;
      }

      resumo.tenants += 1;
      await cancelarPassosDeQuemRespondeu(tenantId);
      resumo.agendadas += await executarAgendadas(tenantId, opcoes);
      resumo.followUps += await seguirLeadsSemResposta(tenantId, opcoes);
      resumo.datas += await dispararPorData(tenantId, { ...opcoes, fusoHorario });
      resumo.reativacoes += await reativarSemInteracao(tenantId, opcoes);
    } catch (erro) {
      resumo.falhas += 1;

      console.warn(
        `${PREFIXO_DO_LOG} varredura por tempo falhou (tenant ${tenantId}): ${codigoDoErro(erro)}`,
      );
    }
  }

  return resumo;
}
