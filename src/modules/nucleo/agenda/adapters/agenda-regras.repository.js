/**
 * @file ADAPTER: `modulo_agenda.regra` (migration 0118), a regra AG-06 por tenant e por recurso.
 * Toda leitura e escrita passa por `getTenantClient` (RLS) e ainda filtra `tenant_id`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

const FIRST_RESULT_INDEX = 0;

/**
 * @typedef {object} RegraRow
 * @property {string | null} recurso_id  nulo = o padrão do tenant
 * @property {number} antecedencia_minima_minutos
 * @property {number | null} antecedencia_maxima_dias
 * @property {number | null} limite_por_dia
 * @property {Date} updated_at
 */

const primeiro = (rows) => rows[FIRST_RESULT_INDEX];

/**
 * A regra padrão do tenant e as exceções por recurso (padrão primeiro).
 *
 * @param {string} tenantId
 * @returns {Promise<RegraRow[]>}
 */
export function listarRegras(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        recurso_id,
        antecedencia_minima_minutos,
        antecedencia_maxima_dias,
        limite_por_dia,
        updated_at
      FROM
        modulo_agenda.regra
      WHERE
        tenant_id = ${tenantId}::uuid
      ORDER BY
        recurso_id NULLS FIRST
    `,
  );
}

/**
 * A regra de um escopo: um recurso ou, com `recursoId` nulo, o padrão do tenant.
 *
 * @param {string} tenantId
 * @param {string | null} recursoId
 * @returns {Promise<RegraRow | undefined>}
 */
export function buscarRegra(tenantId, recursoId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        recurso_id,
        antecedencia_minima_minutos,
        antecedencia_maxima_dias,
        limite_por_dia,
        updated_at
      FROM
        modulo_agenda.regra
      WHERE
        tenant_id = ${tenantId}::uuid
        AND recurso_id IS NOT DISTINCT FROM ${recursoId}::uuid
    `.then(primeiro),
  );
}

/**
 * Cria ou troca a regra do escopo (um recurso ou o padrão do tenant, `recursoId` nulo).
 *
 * @param {string} tenantId
 * @param {string | null} recursoId
 * @param {{ antecedenciaMinimaMinutos: number, antecedenciaMaximaDias: number | null,
 *   limitePorDia: number | null }} regra
 * @returns {Promise<RegraRow>}
 */
export function gravarRegra(
  tenantId,
  recursoId,
  { antecedenciaMinimaMinutos, antecedenciaMaximaDias, limitePorDia },
) {
  return getTenantClient(tenantId, async (tx) => {
    const atualizadas = await tx.$queryRaw`
      UPDATE modulo_agenda.regra
      SET
        antecedencia_minima_minutos = ${antecedenciaMinimaMinutos}::integer,
        antecedencia_maxima_dias = ${antecedenciaMaximaDias}::integer,
        limite_por_dia = ${limitePorDia}::integer,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND recurso_id IS NOT DISTINCT FROM ${recursoId}::uuid
      RETURNING
        recurso_id,
        antecedencia_minima_minutos,
        antecedencia_maxima_dias,
        limite_por_dia,
        updated_at
    `;

    if (atualizadas.length > FIRST_RESULT_INDEX) {
      return atualizadas[FIRST_RESULT_INDEX];
    }

    return tx.$queryRaw`
      INSERT INTO
        modulo_agenda.regra (
          tenant_id,
          recurso_id,
          antecedencia_minima_minutos,
          antecedencia_maxima_dias,
          limite_por_dia
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${recursoId}::uuid,
          ${antecedenciaMinimaMinutos}::integer,
          ${antecedenciaMaximaDias}::integer,
          ${limitePorDia}::integer
        )
      RETURNING
        recurso_id,
        antecedencia_minima_minutos,
        antecedencia_maxima_dias,
        limite_por_dia,
        updated_at
    `.then(primeiro);
  });
}

/**
 * Apaga a exceção de um recurso (volta a valer o padrão do tenant).
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<boolean>}  `true` se havia exceção
 */
export function removerRegraDoRecurso(tenantId, recursoId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      DELETE FROM modulo_agenda.regra
      WHERE
        tenant_id = ${tenantId}::uuid
        AND recurso_id = ${recursoId}::uuid
      RETURNING
        id
    `.then((rows) => rows.length > FIRST_RESULT_INDEX),
  );
}
