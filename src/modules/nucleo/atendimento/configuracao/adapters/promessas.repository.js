/**
 * @file ADAPTER: promessas proibidas do dono (`promessas_proibidas`, migration 0103). Lê e grava
 * pelo tenant (RLS).
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * REPOSITORY: a lista do tenant é substituída inteira a cada gravação, numa transação, com
 * trava por tenant para duas gravações ao mesmo tempo não se misturarem (como os campos, 0100).
 */

/**
 * Os termos na ordem em que o dono gravou.
 *
 * @param {string} tenantId
 * @returns {Promise<string[]>}
 */
export function lerPromessasProibidas(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ texto: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          texto
        FROM
          modulo_atendimento.promessas_proibidas
        WHERE
          tenant_id = ${tenantId}::uuid
        ORDER BY
          ordem
      `
    );

    return linhas.map((linha) => linha.texto);
  });
}

/**
 * @param {string} tenantId
 * @param {{ promessas: string[], usuarioId: string }} dados
 */
export function substituirPromessasProibidas(tenantId, { promessas, usuarioId }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`atendimento:promessas:${tenantId}`}, 0))
    `;

    await tx.$executeRaw`
      DELETE FROM modulo_atendimento.promessas_proibidas
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    if (promessas.length === 0) {
      return;
    }

    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.promessas_proibidas (tenant_id, ordem, texto, atualizado_por)
      SELECT
        ${tenantId}::uuid,
        (t.posicao - 1)::smallint,
        t.texto,
        ${usuarioId}::uuid
      FROM
        unnest(${promessas}::TEXT[]) WITH ORDINALITY AS t (texto, posicao)
    `;
  });
}
