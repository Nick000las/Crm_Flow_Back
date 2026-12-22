/**
 * @file ADAPTER: `modulo_agenda.recurso` (migration 0116). Toda leitura e escrita passa por
 * `getTenantClient` (RLS) e ainda filtra `tenant_id`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

const FIRST_RESULT_INDEX = 0;

/**
 * @typedef {object} RecursoRow
 * @property {string} id
 * @property {string} tipo
 * @property {string} nome
 * @property {string | null} descricao
 * @property {string | null} usuario_id
 * @property {string | null} unidade_id
 * @property {string | null} endereco
 * @property {string | null} link_do_mapa
 * @property {boolean} ativo
 * @property {Date} created_at
 * @property {Date} updated_at
 */

const primeiro = (rows) => rows[FIRST_RESULT_INDEX];

/** Escapa `%`, `_` e `\` para a busca por trecho ser literal. */
function trechoLiteral(busca) {
  return `%${busca.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`;
}

/**
 * Uma página de recursos por tipo e nome, com o total do filtro em `total`.
 *
 * @param {string} tenantId
 * @param {{ tipo?: string, ativo?: boolean, busca?: string, limite: number,
 *   deslocamento: number }} filtro
 * @returns {Promise<(RecursoRow & { total: number })[]>}
 */
export function listarRecursos(tenantId, { tipo, ativo, busca, limite, deslocamento }) {
  const trecho = busca ? trechoLiteral(busca) : null;

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id,
        tipo,
        nome,
        descricao,
        usuario_id,
        unidade_id,
        endereco,
        link_do_mapa,
        ativo,
        created_at,
        updated_at,
        COUNT(*) OVER ()::int AS total
      FROM
        modulo_agenda.recurso
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          ${tipo}::text IS NULL
          OR tipo = ${tipo}::text
        )
        AND (
          ${ativo}::boolean IS NULL
          OR ativo = ${ativo}::boolean
        )
        AND (
          ${trecho}::text IS NULL
          OR nome ILIKE ${trecho}::text
        )
      ORDER BY
        tipo,
        lower(nome),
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
 * @param {string} recursoId
 * @returns {Promise<RecursoRow | undefined>}
 */
export function buscarRecurso(tenantId, recursoId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id,
        tipo,
        nome,
        descricao,
        usuario_id,
        unidade_id,
        endereco,
        link_do_mapa,
        ativo,
        created_at,
        updated_at
      FROM
        modulo_agenda.recurso
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${recursoId}::uuid
    `.then(primeiro),
  );
}

/**
 * Outro recurso do mesmo tipo com o mesmo nome (sem diferenciar maiúscula).
 *
 * @param {string} tenantId
 * @param {string} tipo
 * @param {string} nome
 * @param {string | null} [exceto]  id do recurso que está sendo editado
 * @returns {Promise<{ id: string } | undefined>}
 */
export function buscarRecursoPorNome(tenantId, tipo, nome, exceto = null) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id
      FROM
        modulo_agenda.recurso
      WHERE
        tenant_id = ${tenantId}::uuid
        AND tipo = ${tipo}
        AND lower(nome) = lower(${nome})
        AND (
          ${exceto}::uuid IS NULL
          OR id <> ${exceto}::uuid
        )
    `.then(primeiro),
  );
}

/**
 * O usuário existe neste tenant? (`usuarios` tem RLS; a FK composta também protege.)
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @returns {Promise<boolean>}
 */
export function usuarioExiste(tenantId, usuarioId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id
      FROM
        public.usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${usuarioId}::uuid
    `.then((rows) => rows.length > FIRST_RESULT_INDEX),
  );
}

/**
 * Quais dos ids são recursos deste tenant (devolve os que existem).
 *
 * @param {string} tenantId
 * @param {string[]} ids
 * @returns {Promise<{ id: string, tipo: string, ativo: boolean }[]>}
 */
export function buscarRecursosPorIds(tenantId, ids) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id,
        tipo,
        ativo
      FROM
        modulo_agenda.recurso
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ANY (${ids}::UUID[])
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {{ tipo: string, nome: string, descricao: string | null, usuarioId: string | null,
 *   unidadeId: string | null, endereco?: string | null, linkDoMapa?: string | null,
 *   ativo: boolean }} dados
 * @returns {Promise<RecursoRow>}
 */
export function criarRecurso(tenantId, dados) {
  const { tipo, nome, descricao, usuarioId, unidadeId, ativo } = dados;
  const { endereco = null, linkDoMapa = null } = dados;

  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      INSERT INTO
        modulo_agenda.recurso (
          tenant_id,
          tipo,
          nome,
          descricao,
          usuario_id,
          unidade_id,
          endereco,
          link_do_mapa,
          ativo
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${tipo},
          ${nome},
          ${descricao},
          ${usuarioId}::uuid,
          ${unidadeId}::uuid,
          ${endereco},
          ${linkDoMapa},
          ${ativo}
        )
      RETURNING
        id,
        tipo,
        nome,
        descricao,
        usuario_id,
        unidade_id,
        endereco,
        link_do_mapa,
        ativo,
        created_at,
        updated_at
    `.then(primeiro),
  );
}

/**
 * Grava o recurso inteiro (o service já juntou o que veio com o que existia).
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @param {{ nome: string, descricao: string | null, usuarioId: string | null,
 *   unidadeId: string | null, endereco?: string | null, linkDoMapa?: string | null,
 *   ativo: boolean }} dados
 * @returns {Promise<RecursoRow | undefined>}
 */
export function atualizarRecurso(tenantId, recursoId, dados) {
  const { nome, descricao, usuarioId, unidadeId, endereco, linkDoMapa, ativo } = dados;

  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      UPDATE modulo_agenda.recurso
      SET
        nome = ${nome},
        descricao = ${descricao},
        usuario_id = ${usuarioId}::uuid,
        unidade_id = ${unidadeId}::uuid,
        endereco = ${endereco},
        link_do_mapa = ${linkDoMapa},
        ativo = ${ativo},
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${recursoId}::uuid
      RETURNING
        id,
        tipo,
        nome,
        descricao,
        usuario_id,
        unidade_id,
        endereco,
        link_do_mapa,
        ativo,
        created_at,
        updated_at
    `.then(primeiro),
  );
}

/**
 * Exclui o recurso; expediente, bloqueios, regra e vínculos com serviços saem em cascata.
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<{ id: string } | undefined>}
 */
export function removerRecurso(tenantId, recursoId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      DELETE FROM modulo_agenda.recurso
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${recursoId}::uuid
      RETURNING
        id
    `.then(primeiro),
  );
}
