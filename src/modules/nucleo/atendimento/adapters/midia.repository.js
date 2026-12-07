/**
 * @file Repositório de vínculo e estado de download de mídias no atendimento.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { ERROS_DA_MENSAGEM } from '../constants.js';

/**
 * ADAPTER: a mídia de uma mensagem recebida (`mensagens.arquivo_id` e
 * `erro_codigo`), gravada pelo job de mídia.
 */

/**
 * @param {string} tenantId
 * @param {string} mensagemId
 * @returns {Promise<{ tipo: string, arquivoId: string | null, erroCodigo: string | null } | null>}
 */
export function buscarMidiaDaMensagem(tenantId, mensagemId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        tipo,
        arquivo_id::text AS "arquivoId",
        erro_codigo AS "erroCodigo"
      FROM
        modulo_atendimento.mensagens
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
    `;

    return (
      /** @type {{ tipo: string, arquivoId: string | null, erroCodigo: string | null }[]} */ (
        linhas
      )[0] ?? null
    );
  });
}

/**
 * Aponta a mensagem para o arquivo guardado, se ela ainda não tem um e a
 * mídia não foi dada como indisponível (inclusive pela anonimização do
 * titular, C4, que marca `midia_indisponivel` com o download em andamento).
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {string} arquivoId
 * @returns {Promise<boolean>} se gravou
 */
export function gravarArquivoDaMensagem(tenantId, mensagemId, arquivoId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        arquivo_id = ${arquivoId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
        AND arquivo_id IS NULL
        AND erro_codigo IS DISTINCT FROM ${ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL}
    `;

    return linhas > 0;
  });
}

/**
 * A mídia não vai chegar: `erro_codigo = 'midia_indisponivel'`, `arquivo_id`
 * continua nulo. Mensagem que já tem arquivo não muda.
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 */
export function marcarMidiaIndisponivel(tenantId, mensagemId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        erro_codigo = ${ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${mensagemId}::uuid
        AND arquivo_id IS NULL
    `,
  );
}
