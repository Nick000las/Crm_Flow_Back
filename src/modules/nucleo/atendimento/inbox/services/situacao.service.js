/**
 * @file Situação da conversa no inbox (S2-G05, INB-15): resolver à mão, marcar como pendente,
 * adiar até uma data (ou atalho) e retomar. A varredura do worker devolve a conversa adiada na
 * data e avisa o responsável pelo sino, uma vez por adiamento. Quem vê a conversa (EQP-06) age nela;
 * a visibilidade é a mesma da lista.
 * @layer service
 */
import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';
import { MODULO_ATENDIMENTO, STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';

import {
  buscarFusoDoTenant,
  devolverAdiadasVencidasDoTenant,
  gravarSituacao,
  resolverConversaManual,
} from '../adapters/situacao.repository.js';
import { buscarResponsavelDaConversa } from '../adapters/tempo-real.repository.js';
import { TIPOS_DE_AVISO } from '../constants.js';
import {
  ACOES_DA_SITUACAO,
  ADIAMENTO,
  MENSAGENS_DA_SITUACAO,
  SITUACOES_DA_CONVERSA,
  TIPO_DE_NOTIFICACAO_DO_RETORNO,
} from '../situacao.constants.js';
import { instanteDoAtalho } from '../situacao.js';
import { podeVerConversa } from '../visibilidade.js';

/** @typedef {{ tenantId: string, userId: string, role: string }} Leitor */

const PREFIXO_DO_LOG = '[atendimento]';
const MS_POR_DIA = 86_400_000;

/**
 * A conversa existe no tenant e o leitor pode vê-la; fora disso 404 (não se revela a conversa de
 * outro).
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
async function conversaVisivel(leitor, conversaId) {
  const conversa = await buscarResponsavelDaConversa(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado(MENSAGENS_DA_SITUACAO.CONVERSA_NAO_ENCONTRADA);
  }

  return conversa;
}

/**
 * A data do adiamento: o atalho (no fuso do tenant) ou a data informada, que precisa ser a partir de
 * agora e no máximo um ano à frente.
 *
 * @param {{ atalho?: string, ate?: string }} entrada
 * @param {Date} agora
 * @param {string} fuso
 * @returns {Date}
 */
export function calcularAdiamento({ atalho, ate }, agora, fuso) {
  if (atalho) {
    return instanteDoAtalho(atalho, agora, fuso);
  }

  if (!ate) {
    throw erroDeValidacao('ate', MENSAGENS_DA_SITUACAO.ATALHO_OU_DATA);
  }

  const data = new Date(ate);

  if (Number.isNaN(data.getTime())) {
    throw erroDeValidacao('ate', MENSAGENS_DA_SITUACAO.DATA_INVALIDA);
  }

  if (data.getTime() < agora.getTime() + ADIAMENTO.ANTECEDENCIA_MINIMA_MS) {
    throw erroDeValidacao('ate', MENSAGENS_DA_SITUACAO.DATA_NO_PASSADO);
  }

  if (data.getTime() > agora.getTime() + ADIAMENTO.HORIZONTE_MAXIMO_DIAS * MS_POR_DIA) {
    throw erroDeValidacao('ate', MENSAGENS_DA_SITUACAO.DATA_DISTANTE);
  }

  return data;
}

/**
 * O que a ação grava. `resolver` tem o próprio caminho (o evento do C1).
 *
 * @param {{ acao: string, atalho?: string, ate?: string }} entrada
 * @param {Date} agora
 * @param {() => Promise<string>} fusoDoTenant  lido só quando a ação adia
 */
async function mudancaDaAcao(entrada, agora, fusoDoTenant) {
  if (entrada.acao === ACOES_DA_SITUACAO.PENDENTE) {
    return { situacao: SITUACOES_DA_CONVERSA.PENDENTE, adiadaAte: null };
  }

  if (entrada.acao === ACOES_DA_SITUACAO.RETOMAR) {
    return { situacao: SITUACOES_DA_CONVERSA.NENHUMA, adiadaAte: null };
  }

  return {
    situacao: SITUACOES_DA_CONVERSA.ADIADA,
    adiadaAte: calcularAdiamento(entrada, agora, await fusoDoTenant()),
  };
}

/**
 * PATCH /atendimento/conversas/:conversaId/situacao (DONO e OPERADOR, pela rota). Devolve a
 * situação depois da ação e `alterou` (ação repetida não grava nem avisa de novo).
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {{ acao: string, atalho?: string, ate?: string }} entrada
 */
export async function alterarSituacaoDaConversa(leitor, conversaId, entrada) {
  await conversaVisivel(leitor, conversaId);

  const agora = new Date();
  const fuso = () => buscarFusoDoTenant(leitor.tenantId);
  const estado =
    entrada.acao === ACOES_DA_SITUACAO.RESOLVER
      ? await resolverConversaManual(leitor.tenantId, conversaId)
      : await gravarSituacao(
          leitor.tenantId,
          conversaId,
          await mudancaDaAcao(entrada, agora, fuso),
        );

  if (!estado) {
    throw erroNaoEncontrado(MENSAGENS_DA_SITUACAO.CONVERSA_NAO_ENCONTRADA);
  }

  if (
    entrada.acao !== ACOES_DA_SITUACAO.RESOLVER &&
    estado.status === STATUS_DA_CONVERSA.RESOLVIDA
  ) {
    throw erroDeConflito('situacao', MENSAGENS_DA_SITUACAO.CONVERSA_RESOLVIDA);
  }

  if (estado.alterou) {
    await avisarSemFalhar(leitor.tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);
  }

  return {
    conversaId,
    status: estado.status,
    situacao: estado.situacao,
    adiadaAte: estado.adiadaAte ? estado.adiadaAte.toISOString() : null,
    alterou: estado.alterou,
  };
}

/**
 * Notifica o responsável pelo retorno (sem responsável, os donos ativos). A chave de dedupe é a
 * conversa e a data do adiamento: a mesma devolução nunca gera dois avisos.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, responsavelId: string | null, adiadaAte: Date }} retorno
 */
async function notificarRetorno(tenantId, { conversaId, responsavelId, adiadaAte }) {
  try {
    const destinatarios = responsavelId ? [responsavelId] : await donosAtivosDoTenant(tenantId);

    if (destinatarios.length === 0) {
      return;
    }

    await criarNotificacoes(
      tenantId,
      destinatarios.map((usuarioId) => ({
        usuarioId,
        modulo: MODULO_ATENDIMENTO,
        tipo: TIPO_DE_NOTIFICACAO_DO_RETORNO,
        titulo: MENSAGENS_DA_SITUACAO.TITULO_DO_RETORNO,
        corpo: MENSAGENS_DA_SITUACAO.CORPO_DO_RETORNO,
        dados: { conversaId },
        chaveDedup: `${TIPO_DE_NOTIFICACAO_DO_RETORNO}:${conversaId}:${adiadaAte.toISOString()}`,
      })),
    );
  } catch {
    console.error(
      `${PREFIXO_DO_LOG} retorno da conversa adiada não notificado: conversa ${conversaId} (tenant ${tenantId})`,
    );
  }
}

/**
 * Varredura do worker (a cada minuto): devolve ao foco as conversas adiadas cuja data chegou,
 * avisa o responsável e a tela. Resolvida no meio do adiamento: só limpa a marca, sem aviso.
 * Uma falha de tenant não para os outros.
 *
 * @returns {Promise<{ devolvidas: number, falhas: number }>}
 */
export async function devolverAdiadasVencidas() {
  const total = { devolvidas: 0, falhas: 0 };

  for (const { tenantId } of await listarTenantsAtivosDoModulo(MODULO_ATENDIMENTO)) {
    try {
      const retornos = await devolverAdiadasVencidasDoTenant(tenantId, ADIAMENTO.LOTE_DA_VARREDURA);

      for (const retorno of retornos) {
        if (retorno.status === STATUS_DA_CONVERSA.RESOLVIDA) {
          continue;
        }

        await notificarRetorno(tenantId, retorno);
        await avisarSemFalhar(tenantId, retorno.conversaId, TIPOS_DE_AVISO.CONVERSA);
        total.devolvidas += 1;
      }
    } catch {
      total.falhas += 1;
      console.warn(`${PREFIXO_DO_LOG} devolver adiadas: tenant ${tenantId} falhou`);
    }
  }

  return total;
}
