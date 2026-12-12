/**
 * @file ADAPTER: `modulo_agenda.expediente` (migration 0117). Toda leitura e escrita passa por
 * `getTenantClient` (RLS) e ainda filtra `tenant_id`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {object} ExpedienteRow
 * @property {number} dia_semana
 * @property {number} inicio_minutos
 * @property {number} fim_minutos
 */

/**
 * O expediente semanal do recurso, por dia e horário.
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<ExpedienteRow[]>}
 */
export function listarExpediente(tenantId, recursoId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        dia_semana,
        inicio_minutos,
        fim_minutos
      FROM
        modulo_agenda.expediente
      WHERE
        tenant_id = ${tenantId}::uuid
        AND recurso_id = ${recursoId}::uuid
      ORDER BY
        dia_semana,
        inicio_minutos
    `,
  );
}

/**
 * Troca, numa transação, o expediente inteiro do recurso.
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @param {{ diaSemana: number, inicio: number, fim: number }[]} intervalos
 * @returns {Promise<void>}
 */
export function substituirExpediente(tenantId, recursoId, intervalos) {
  const dias = intervalos.map((item) => item.diaSemana);
  const inicios = intervalos.map((item) => item.inicio);
  const fins = intervalos.map((item) => item.fim);

  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      DELETE FROM modulo_agenda.expediente
      WHERE
        tenant_id = ${tenantId}::uuid
        AND recurso_id = ${recursoId}::uuid
    `;

    await tx.$executeRaw`
      INSERT INTO
        modulo_agenda.expediente (tenant_id, recurso_id, dia_semana, inicio_minutos, fim_minutos)
      SELECT
        ${tenantId}::uuid,
        ${recursoId}::uuid,
        dia,
        inicio,
        fim
      FROM
        unnest(${dias}::SMALLINT[], ${inicios}::SMALLINT[], ${fins}::SMALLINT[]) AS t (dia, inicio, fim)
    `;
  });
}
