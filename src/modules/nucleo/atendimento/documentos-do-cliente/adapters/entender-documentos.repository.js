/**
 * @file ADAPTER: a chave por tenant `config_bot.entender_documentos` (migration 0217). As leituras
 * ficam em `leituras_de_imagem` (`imagens/adapters/imagens.repository.js`), com `origem = 'documento'`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @param {string} tenantId
 * @returns {Promise<boolean>}
 */
export function lerChaveDeDocumentos(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        entender_documentos AS ligado
      FROM
        modulo_atendimento.config_bot
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    return /** @type {{ ligado: boolean }[]} */ (linhas)[0]?.ligado ?? false;
  });
}

/**
 * Cria a linha de `config_bot` se faltar, com `ligado = FALSE` (não liga o bot).
 *
 * @param {string} tenantId
 * @param {{ ligado: boolean, usuarioId: string }} dados
 */
export function gravarChaveDeDocumentos(tenantId, { ligado, usuarioId }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.config_bot (tenant_id, entender_documentos, atualizado_em, atualizado_por)
      VALUES
        (${tenantId}::uuid, ${ligado}, CURRENT_TIMESTAMP, ${usuarioId}::uuid)
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        entender_documentos = EXCLUDED.entender_documentos,
        atualizado_em = EXCLUDED.atualizado_em,
        atualizado_por = EXCLUDED.atualizado_por
    `,
  );
}
