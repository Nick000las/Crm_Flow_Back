/**
 * @file ADAPTER: instruções do bot (`config_bot.instrucoes`, migration 0102). Lê e grava pelo tenant (RLS).
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * REPOSITORY: a coluna `instrucoes` de `modulo_atendimento.config_bot`. Sem linha, o texto é vazio.
 * A gravação cria a linha com `ligado = FALSE` e não mexe na chave do bot.
 */

/**
 * @param {string} tenantId
 * @returns {Promise<string>}
 */
export function lerInstrucoes(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        instrucoes
      FROM
        modulo_atendimento.config_bot
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    return /** @type {{ instrucoes: string }[]} */ (linhas)[0]?.instrucoes ?? '';
  });
}

/**
 * @param {string} tenantId
 * @param {{ instrucoes: string, usuarioId: string }} dados
 */
export function gravarInstrucoes(tenantId, { instrucoes, usuarioId }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.config_bot (tenant_id, instrucoes, atualizado_em, atualizado_por)
        VALUES
          (${tenantId}::uuid, ${instrucoes}, CURRENT_TIMESTAMP, ${usuarioId}::uuid)
        ON CONFLICT (tenant_id) DO UPDATE
        SET
          instrucoes = EXCLUDED.instrucoes,
          atualizado_em = EXCLUDED.atualizado_em,
          atualizado_por = EXCLUDED.atualizado_por
      `,
  );
}
