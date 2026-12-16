/**
 * @file Os gatilhos por TEMPO do módulo `automacoes` (S2-F02 e S2-F03, C15 v2), a varredura do
 * worker (a cada minuto):
 *  - pós-venda: as ações agendadas no ganho que venceram (X dias depois) rodam agora, com as
 *    mesmas travas da entrada na etapa (anti-laço, cascata, opt-out, limite diário, autonomia);
 *  - follow-up: o lead que parou de responder (nossa mensagem foi a última, há X horas ou dias)
 *    ganha uma rodada de ações, no máximo N por lead e só enquanto o cliente não responde. Mensagem
 *    é sempre TEMPLATE aprovado (vale dentro e fora da janela de 24 h da Meta).
 * Idempotência igual à da etapa: `evento_id` do follow-up = `sr:<última mensagem>`; o ganho usa o
 * evento do CRM. Um tenant com erro não segura os outros.
 * @layer service
 */
import { obterApiPublica } from '#core/registry/modules.js';
import { listarTenantsAtivosDoModulo, moduloAtivo } from '#core/tenant/module-access.js';

import {
  contarRodadasDeFollowUp,
  listarAgendadasVencidas,
  mudarEstadoDaExecucao,
  reservarExecucao,
} from '../adapters/execucoes.repository.js';
import {
  DEPENDENCIAS,
  ESTADOS_DA_EXECUCAO as E,
  MODULO_AUTOMACOES,
  PREFIXO_DO_LOG,
  QUANDO,
  VARREDURA,
} from '../constants.js';
import {
  configuracaoDoTenant,
  decidir,
  gravarDesfecho,
  responsavelPelaAutomacao,
} from './motor.service.js';
import { eventoDoFollowUp, gatilhosDoTipo, janelaDoSilencio } from './regras.js';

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
 * A varredura do worker: para cada tenant com o módulo, o que venceu e quem ficou em silêncio.
 *
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ tenants: number, agendadas: number, followUps: number, falhas: number }>}
 */
export async function varrerGatilhosPorTempo(opcoes = {}) {
  const resumo = { tenants: 0, agendadas: 0, followUps: 0, falhas: 0 };

  for (const { tenantId } of await listarTenantsAtivosDoModulo(MODULO_AUTOMACOES)) {
    try {
      if (!(await moduloAtivo(tenantId, MODULO_AUTOMACOES))) {
        continue;
      }

      resumo.tenants += 1;
      resumo.agendadas += await executarAgendadas(tenantId, opcoes);
      resumo.followUps += await seguirLeadsSemResposta(tenantId, opcoes);
    } catch (erro) {
      resumo.falhas += 1;

      console.warn(
        `${PREFIXO_DO_LOG} varredura por tempo falhou (tenant ${tenantId}): ${codigoDoErro(erro)}`,
      );
    }
  }

  return resumo;
}
