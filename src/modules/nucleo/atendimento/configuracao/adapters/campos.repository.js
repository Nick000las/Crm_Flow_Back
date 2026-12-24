/**
 * @file ADAPTER: campos que o bot coleta (`campos_coletados`, migration 0100). Lê e grava pelo tenant (RLS).
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * REPOSITORY: a lista do tenant é substituída inteira a cada gravação, numa transação, com
 * trava por tenant para duas gravações ao mesmo tempo não se misturarem.
 */

/**
 * @param {string} tenantId
 * @returns {Promise<{ chave: string, obrigatorio: boolean }[]>}
 */
export function lerCamposMarcados(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$queryRaw`
        SELECT
          chave,
          obrigatorio
        FROM
          modulo_atendimento.campos_coletados
        WHERE
          tenant_id = ${tenantId}::uuid
        ORDER BY
          chave
      `,
  );
}

/**
 * @param {string} tenantId
 * @param {{ campos: { chave: string, obrigatorio: boolean }[], usuarioId: string }} dados
 */
export function substituirCamposMarcados(tenantId, { campos, usuarioId }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`atendimento:campos:${tenantId}`}, 0))
    `;

    await tx.$executeRaw`
      DELETE FROM modulo_atendimento.campos_coletados
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    if (campos.length === 0) {
      return;
    }

    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.campos_coletados (tenant_id, chave, obrigatorio, atualizado_por)
      SELECT
        ${tenantId}::uuid,
        t.chave,
        t.obrigatorio,
        ${usuarioId}::uuid
      FROM
        unnest(${campos.map((campo) => campo.chave)}::VARCHAR[], ${campos.map((campo) => campo.obrigatorio)}::BOOLEAN[]) AS t (chave, obrigatorio)
    `;
  });
}
