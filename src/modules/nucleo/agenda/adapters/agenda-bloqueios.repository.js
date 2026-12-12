/**
 * @file ADAPTER: `modulo_agenda.bloqueio` (migration 0117). Toda leitura e escrita passa por
 * `getTenantClient` (RLS) e ainda filtra `tenant_id`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

const FIRST_RESULT_INDEX = 0;

/**
 * @typedef {object} BloqueioRow
 * @property {string} id
 * @property {string | null} recurso_id
 * @property {string} tipo
 * @property {string | null} motivo
 * @property {Date} inicio
 * @property {Date} fim
 * @property {Date} created_at
 * @property {Date} updated_at
 */

const primeiro = (rows) => rows[FIRST_RESULT_INDEX];

/**
 * Uma página de bloqueios, do mais recente para o mais antigo, com o total em `total`. `de` e
 * `ate` pegam o que encosta no período. `recursoId` traz só os desse recurso.
 *
 * @param {string} tenantId
 * @param {{ recursoId?: string, tipo?: string, de?: Date, ate?: Date, limite: number,
 *   deslocamento: number }} filtro
 * @returns {Promise<(BloqueioRow & { total: number })[]>}
 */
export function listarBloqueios(tenantId, { recursoId, tipo, de, ate, limite, deslocamento }) {
  const recurso = recursoId ?? null;
  const tipoFiltro = tipo ?? null;
  const desde = de ?? null;
  const ateData = ate ?? null;

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id,
        recurso_id,
        tipo,
        motivo,
        inicio,
        fim,
        created_at,
        updated_at,
        COUNT(*) OVER ()::int AS total
      FROM
        modulo_agenda.bloqueio
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          ${recurso}::uuid IS NULL
          OR recurso_id = ${recurso}::uuid
        )
        AND (
          ${tipoFiltro}::text IS NULL
          OR tipo = ${tipoFiltro}::text
        )
        AND (
          ${desde}::timestamptz IS NULL
          OR fim > ${desde}::timestamptz
        )
        AND (
          ${ateData}::timestamptz IS NULL
          OR inicio < ${ateData}::timestamptz
        )
      ORDER BY
        inicio DESC,
        id
      LIMIT
        ${limite}
      OFFSET
        ${deslocamento}
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} bloqueioId
 * @returns {Promise<BloqueioRow | undefined>}
 */
export function buscarBloqueio(tenantId, bloqueioId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id,
        recurso_id,
        tipo,
        motivo,
        inicio,
        fim,
        created_at,
        updated_at
      FROM
        modulo_agenda.bloqueio
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${bloqueioId}::uuid
    `.then(primeiro),
  );
}

/**
 * Os bloqueios que encostam no período e valem para algum dos recursos (ou para o tenant
 * inteiro, `recurso_id` nulo).
 *
 * @param {string} tenantId
 * @param {string[]} recursoIds
 * @param {{ de: Date, ate: Date }} periodo
 * @returns {Promise<Pick<BloqueioRow, 'inicio' | 'fim'>[]>}
 */
export function listarBloqueiosAplicaveis(tenantId, recursoIds, { de, ate }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        inicio,
        fim
      FROM
        modulo_agenda.bloqueio
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          recurso_id IS NULL
          OR recurso_id = ANY (${recursoIds}::UUID[])
        )
        AND fim > ${de}::timestamptz
        AND inicio < ${ate}::timestamptz
      ORDER BY
        inicio
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {{ recursoId: string | null, tipo: string, motivo: string | null, inicio: Date,
 *   fim: Date }} dados
 * @returns {Promise<BloqueioRow>}
 */
export function criarBloqueio(tenantId, { recursoId, tipo, motivo, inicio, fim }) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      INSERT INTO
        modulo_agenda.bloqueio (tenant_id, recurso_id, tipo, motivo, inicio, fim)
      VALUES
        (
          ${tenantId}::uuid,
          ${recursoId}::uuid,
          ${tipo},
          ${motivo},
          ${inicio}::timestamptz,
          ${fim}::timestamptz
        )
      RETURNING
        id,
        recurso_id,
        tipo,
        motivo,
        inicio,
        fim,
        created_at,
        updated_at
    `.then(primeiro),
  );
}

/**
 * Grava o bloqueio inteiro (o service já juntou o que veio com o que existia).
 *
 * @param {string} tenantId
 * @param {string} bloqueioId
 * @param {{ recursoId: string | null, tipo: string, motivo: string | null, inicio: Date,
 *   fim: Date }} dados
 * @returns {Promise<BloqueioRow | undefined>}
 */
export function atualizarBloqueio(tenantId, bloqueioId, { recursoId, tipo, motivo, inicio, fim }) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      UPDATE modulo_agenda.bloqueio
      SET
        recurso_id = ${recursoId}::uuid,
        tipo = ${tipo},
        motivo = ${motivo},
        inicio = ${inicio}::timestamptz,
        fim = ${fim}::timestamptz,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${bloqueioId}::uuid
      RETURNING
        id,
        recurso_id,
        tipo,
        motivo,
        inicio,
        fim,
        created_at,
        updated_at
    `.then(primeiro),
  );
}

/**
 * @param {string} tenantId
 * @param {string} bloqueioId
 * @returns {Promise<{ id: string } | undefined>}
 */
export function removerBloqueio(tenantId, bloqueioId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      DELETE FROM modulo_agenda.bloqueio
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${bloqueioId}::uuid
      RETURNING
        id
    `.then(primeiro),
  );
}
