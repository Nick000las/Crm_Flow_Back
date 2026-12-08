/**
 * @file ADAPTER: espera para juntar as mensagens picadas (`config_bot.espera_agrupar_segundos`,
 * migration 0103). Lê e grava pelo tenant (RLS).
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * REPOSITORY: a coluna `espera_agrupar_segundos` de `modulo_atendimento.config_bot`. Sem linha,
 * `null` (o service aplica o padrão). A gravação cria a linha com `ligado = FALSE` e não mexe
 * na chave do bot nem nas instruções.
 */

/**
 * @param {string} tenantId
 * @returns {Promise<number | null>}
 */
export function lerEsperaParaAgrupar(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        espera_agrupar_segundos::int AS segundos
      FROM
        modulo_atendimento.config_bot
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    return /** @type {{ segundos: number }[]} */ (linhas)[0]?.segundos ?? null;
  });
}

/**
 * @param {string} tenantId
 * @param {{ segundos: number, usuarioId: string }} dados
 */
export function gravarEsperaParaAgrupar(tenantId, { segundos, usuarioId }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.config_bot (tenant_id, espera_agrupar_segundos, atualizado_em, atualizado_por)
        VALUES
          (${tenantId}::uuid, ${segundos}::smallint, CURRENT_TIMESTAMP, ${usuarioId}::uuid)
        ON CONFLICT (tenant_id) DO UPDATE
        SET
          espera_agrupar_segundos = EXCLUDED.espera_agrupar_segundos,
          atualizado_em = EXCLUDED.atualizado_em,
          atualizado_por = EXCLUDED.atualizado_por
      `,
  );
}
