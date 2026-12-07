/**
 * @file Repositório da transcrição de áudio: lê e grava `mensagens.transcricao`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { ERROS_DA_MENSAGEM } from '../constants.js';

/**
 * ADAPTER: o estado da mensagem de áudio para o job da transcrição (S1-C05).
 */

/**
 * @typedef {{
 *   tipo: string, direcao: string, conversaId: string, arquivoId: string | null,
 *   transcricao: string | null, erroCodigo: string | null,
 * }} MensagemParaTranscrever
 */

/**
 * @param {string} tenantId
 * @param {string} mensagemId
 * @returns {Promise<MensagemParaTranscrever | null>}
 */
export function buscarMensagemParaTranscrever(tenantId, mensagemId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        tipo,
        direcao,
        conversa_id::text AS "conversaId",
        arquivo_id::text AS "arquivoId",
        transcricao,
        erro_codigo AS "erroCodigo"
      FROM
        modulo_atendimento.mensagens
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
    `;

    return /** @type {MensagemParaTranscrever[]} */ (linhas)[0] ?? null;
  });
}

/**
 * Grava o texto se a mensagem ainda não tem transcrição e a mídia segue
 * disponível (a anonimização do titular, C4, limpa texto e mídia e marca
 * `midia_indisponivel`: o texto não pode voltar depois disso).
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {string} texto
 * @returns {Promise<boolean>} se gravou
 */
export function gravarTranscricao(tenantId, mensagemId, texto) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        transcricao = ${texto}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
        AND tipo = 'audio'
        AND transcricao IS NULL
        AND arquivo_id IS NOT NULL
        AND erro_codigo IS DISTINCT FROM ${ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL}
    `;

    return linhas > 0;
  });
}

/**
 * Marca por que a transcrição não vai acontecer (`erro_codigo`); não
 * sobrescreve outro código (ex.: `midia_indisponivel`).
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {string} motivo
 */
export function marcarTranscricaoNaoFeita(tenantId, mensagemId, motivo) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        erro_codigo = ${motivo}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
        AND tipo = 'audio'
        AND direcao = 'entrada'
        AND transcricao IS NULL
        AND erro_codigo IS NULL
    `,
  );
}
