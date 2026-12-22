/**
 * @file ADAPTER: `modulo_agenda.servico` e `servico_recurso` (migration 0116). Toda leitura e
 * escrita passa por `getTenantClient` (RLS) e ainda filtra `tenant_id`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

const FIRST_RESULT_INDEX = 0;

/**
 * @typedef {object} ServicoRow
 * @property {string} id
 * @property {string} nome
 * @property {string | null} descricao
 * @property {string | null} instrucoes_preparo
 * @property {number} duracao_minutos
 * @property {number} intervalo_minutos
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
 * Uma página de serviços por nome, com o total do filtro em `total`. `recursoId` traz só os
 * serviços que aquele recurso atende.
 *
 * @param {string} tenantId
 * @param {{ ativo?: boolean, busca?: string, recursoId?: string, limite: number,
 *   deslocamento: number }} filtro
 * @returns {Promise<(ServicoRow & { total: number })[]>}
 */
export function listarServicos(tenantId, { ativo, busca, recursoId, limite, deslocamento }) {
  const trecho = busca ? trechoLiteral(busca) : null;
  const recurso = recursoId ?? null;

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        s.id,
        s.nome,
        s.descricao,
        s.instrucoes_preparo,
        s.duracao_minutos,
        s.intervalo_minutos,
        s.ativo,
        s.created_at,
        s.updated_at,
        COUNT(*) OVER ()::int AS total
      FROM
        modulo_agenda.servico s
      WHERE
        s.tenant_id = ${tenantId}::uuid
        AND (
          ${ativo}::boolean IS NULL
          OR s.ativo = ${ativo}::boolean
        )
        AND (
          ${trecho}::text IS NULL
          OR s.nome ILIKE ${trecho}::text
        )
        AND (
          ${recurso}::uuid IS NULL
          OR EXISTS (
            SELECT
              1
            FROM
              modulo_agenda.servico_recurso sr
            WHERE
              sr.tenant_id = s.tenant_id
              AND sr.servico_id = s.id
              AND sr.recurso_id = ${recurso}::uuid
          )
        )
      ORDER BY
        lower(s.nome),
        s.id
      LIMIT
        ${limite}
      OFFSET
        ${deslocamento}
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} servicoId
 * @returns {Promise<ServicoRow | undefined>}
 */
export function buscarServico(tenantId, servicoId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id,
        nome,
        descricao,
        instrucoes_preparo,
        duracao_minutos,
        intervalo_minutos,
        ativo,
        created_at,
        updated_at
      FROM
        modulo_agenda.servico
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${servicoId}::uuid
    `.then(primeiro),
  );
}

/**
 * Outro serviço com o mesmo nome (sem diferenciar maiúscula), ativo ou não.
 *
 * @param {string} tenantId
 * @param {string} nome
 * @param {string | null} [exceto]  id do serviço que está sendo editado
 * @returns {Promise<{ id: string } | undefined>}
 */
export function buscarServicoPorNome(tenantId, nome, exceto = null) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id
      FROM
        modulo_agenda.servico
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lower(nome) = lower(${nome})
        AND (
          ${exceto}::uuid IS NULL
          OR id <> ${exceto}::uuid
        )
    `.then(primeiro),
  );
}

/**
 * @param {string} tenantId
 * @param {{ nome: string, descricao: string | null, duracaoMinutos: number,
 *   intervaloMinutos: number, ativo: boolean }} dados
 * @returns {Promise<ServicoRow>}
 */
export function criarServico(tenantId, dados) {
  const { nome, descricao, duracaoMinutos, intervaloMinutos, ativo } = dados;
  const { instrucoesDePreparo = null } = dados;

  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      INSERT INTO
        modulo_agenda.servico (
          tenant_id,
          nome,
          descricao,
          instrucoes_preparo,
          duracao_minutos,
          intervalo_minutos,
          ativo
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${nome},
          ${descricao},
          ${instrucoesDePreparo},
          ${duracaoMinutos}::integer,
          ${intervaloMinutos}::integer,
          ${ativo}
        )
      RETURNING
        id,
        nome,
        descricao,
        instrucoes_preparo,
        duracao_minutos,
        intervalo_minutos,
        ativo,
        created_at,
        updated_at
    `.then(primeiro),
  );
}

/**
 * Grava o serviço inteiro (o service já juntou o que veio com o que existia).
 *
 * @param {string} tenantId
 * @param {string} servicoId
 * @param {{ nome: string, descricao: string | null, duracaoMinutos: number,
 *   intervaloMinutos: number, ativo: boolean }} dados
 * @returns {Promise<ServicoRow | undefined>}
 */
export function atualizarServico(tenantId, servicoId, dados) {
  const { nome, descricao, instrucoesDePreparo, duracaoMinutos, intervaloMinutos, ativo } = dados;

  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      UPDATE modulo_agenda.servico
      SET
        nome = ${nome},
        descricao = ${descricao},
        instrucoes_preparo = ${instrucoesDePreparo},
        duracao_minutos = ${duracaoMinutos}::integer,
        intervalo_minutos = ${intervaloMinutos}::integer,
        ativo = ${ativo},
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${servicoId}::uuid
      RETURNING
        id,
        nome,
        descricao,
        instrucoes_preparo,
        duracao_minutos,
        intervalo_minutos,
        ativo,
        created_at,
        updated_at
    `.then(primeiro),
  );
}

/**
 * @param {string} tenantId
 * @param {string} servicoId
 * @returns {Promise<{ id: string } | undefined>}
 */
export function removerServico(tenantId, servicoId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      DELETE FROM modulo_agenda.servico
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${servicoId}::uuid
      RETURNING
        id
    `.then(primeiro),
  );
}

/**
 * Quem atende cada serviço, para os ids pedidos.
 *
 * @param {string} tenantId
 * @param {string[]} servicoIds
 * @returns {Promise<{ servico_id: string, recurso_id: string }[]>}
 */
export function listarRecursosDosServicos(tenantId, servicoIds) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        servico_id,
        recurso_id
      FROM
        modulo_agenda.servico_recurso
      WHERE
        tenant_id = ${tenantId}::uuid
        AND servico_id = ANY (${servicoIds}::UUID[])
      ORDER BY
        servico_id,
        recurso_id
    `,
  );
}

/**
 * Troca, numa transação, a lista de recursos que atendem o serviço.
 *
 * @param {string} tenantId
 * @param {string} servicoId
 * @param {string[]} recursoIds
 * @returns {Promise<void>}
 */
export function substituirRecursosDoServico(tenantId, servicoId, recursoIds) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      DELETE FROM modulo_agenda.servico_recurso
      WHERE
        tenant_id = ${tenantId}::uuid
        AND servico_id = ${servicoId}::uuid
    `;

    await tx.$executeRaw`
      INSERT INTO
        modulo_agenda.servico_recurso (tenant_id, servico_id, recurso_id)
      SELECT
        ${tenantId}::uuid,
        ${servicoId}::uuid,
        recurso_id
      FROM
        unnest(${recursoIds}::UUID[]) AS recurso_id
    `;
  });
}
