/**
 * @file O silêncio do cliente para as automações (S2-F03, C15 v2): quais conversas do WhatsApp
 * estão sem resposta numa janela de tempo e se uma conversa continua sem resposta desde a mensagem
 * que o gatilho viu. O módulo `automacoes` decide o que fazer; aqui só se lê o atendimento.
 */
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';

import {
  buscarUltimaMensagem,
  buscarUltimasEntradas,
  listarConversasSemResposta as listarConversasGravadas,
  listarPessoasEmSilencio,
} from '../adapters/sem-resposta.repository.js';

/** Como a conversa está em relação à mensagem que o gatilho viu. */
export const SITUACOES_DA_CONVERSA = Object.freeze({
  SEM_RESPOSTA: 'sem_resposta',
  CLIENTE_RESPONDEU: 'cliente_respondeu',
  CONVERSA_ANDOU: 'conversa_andou',
});

/** Atendimento contratado e WhatsApp ligado. @param {string} tenantId */
async function atendimentoLigado(tenantId) {
  const [modulo, whatsapp] = await Promise.all([
    moduloAtivo(tenantId, MODULO_ATENDIMENTO),
    featureAtiva(tenantId, ATENDIMENTO_FEATURES.CANAL_WHATSAPP),
  ]);

  return modulo && whatsapp;
}

/**
 * As conversas em que a nossa mensagem foi a última e o silêncio caiu em [`desde`, `ate`]. Sem
 * atendimento ou sem WhatsApp: nenhuma.
 *
 * @param {string} tenantId
 * @param {{ desde: Date, ate: Date, limite: number }} janela
 */
export async function listarConversasSemResposta(tenantId, { desde, ate, limite }) {
  if (!(await atendimentoLigado(tenantId))) {
    return [];
  }

  return listarConversasGravadas(tenantId, { desde, ate, limite });
}

/**
 * A conversa continua com a mesma última mensagem (a que o gatilho viu)? `cliente_respondeu` se a
 * última agora é do cliente; `conversa_andou` se é outra mensagem nossa (ou a conversa sumiu).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, ultimaMensagemId: string }} pedido
 * @returns {Promise<string>}
 */
export async function situacaoDaConversaSemResposta(tenantId, { conversaId, ultimaMensagemId }) {
  const ultima = await buscarUltimaMensagem(tenantId, conversaId);

  if (ultima?.id === ultimaMensagemId) {
    return SITUACOES_DA_CONVERSA.SEM_RESPOSTA;
  }

  return ultima?.direcao === 'entrada'
    ? SITUACOES_DA_CONVERSA.CLIENTE_RESPONDEU
    : SITUACOES_DA_CONVERSA.CONVERSA_ANDOU;
}

/**
 * Quando cada pessoa escreveu pela última vez (S3-D01: a resposta para a régua).
 *
 * @param {string} tenantId
 * @param {string[]} pessoaIds
 */
export function ultimasMensagensDoCliente(tenantId, pessoaIds) {
  return buscarUltimasEntradas(tenantId, pessoaIds);
}

/**
 * Quem está sem interação desde `ate` (S3-D03). Sem atendimento ou sem WhatsApp: ninguém.
 *
 * @param {string} tenantId
 * @param {{ ate: Date, apos: { pessoaId: string, ultimaMensagemEm: string } | null, limite: number }} consulta
 */
export async function listarPessoasSemInteracao(tenantId, consulta) {
  if (!(await atendimentoLigado(tenantId))) {
    return [];
  }

  return listarPessoasEmSilencio(tenantId, consulta);
}
