/**
 * @file ADAPTER: `modulo_crm.catalogo_item` (migrations 0090 e 0183). Toda leitura e escrita passa por
 * `getTenantClient` (RLS) e ainda filtra `tenant_id`. Também serve ao `listarCatalogo` da API
 * pública (S1-B13), com `ativo: true`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

const FIRST_RESULT_INDEX = 0;

/**
 * ADAPTER: `modulo_crm.catalogo_item` (migration 0090).
 *
 * @typedef {object} ItemRow
 * @property {string} id
 * @property {string} nome
 * @property {string | null} descricao
 * @property {number | null} preco_centavos
 * @property {boolean} a_partir_de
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
 * Itens do tenant por `ordem` e nome (S2-AJ02: a ordem do dono vem antes; sem ordem, por nome),
 * já com as colunas estruturadas da 0183 que o bot lê (`estruturaParaOBot`). Pede uma linha a
 * mais que o `limite` para quem chama saber se houve corte (`truncado`).
 *
 * @param {string} tenantId
 * @param {{ busca?: string, ativo?: boolean, limite: number }} filtro
 * @returns {Promise<ItemRow[]>}
 */
export function listarItens(tenantId, { busca, ativo, limite }) {
  const trecho = busca ? trechoLiteral(busca) : null;

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id,
        nome,
        descricao,
        preco_centavos,
        a_partir_de,
        ativo,
        created_at,
        updated_at,
        tipo,
        categoria,
        descricao_curta,
        unidade,
        preco_especial_centavos,
        preco_especial_inicio,
        preco_especial_fim,
        composicao,
        prazo_texto,
        prazo_valor,
        prazo_unidade,
        arquivado_em,
        ordem,
        versao,
        politica_preco,
        midias::TEXT[] AS midias
      FROM
        modulo_crm.catalogo_item
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          ${ativo}::boolean IS NULL
          OR ativo = ${ativo}::boolean
        )
        AND (
          ${trecho}::text IS NULL
          OR nome ILIKE ${trecho}::text
          OR descricao ILIKE ${trecho}::text
        )
      ORDER BY
        ordem,
        lower(nome),
        id
      LIMIT
        ${limite + 1}
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} itemId
 * @returns {Promise<ItemRow | undefined>}
 */
export function buscarItem(tenantId, itemId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id,
        nome,
        descricao,
        preco_centavos,
        a_partir_de,
        ativo,
        created_at,
        updated_at
      FROM
        modulo_crm.catalogo_item
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${itemId}::uuid
    `.then(primeiro),
  );
}

/**
 * Outro item com o mesmo nome (sem diferenciar maiúscula), ativo ou não.
 *
 * @param {string} tenantId
 * @param {string} nome
 * @param {string | null} [exceto]  id do item que está sendo editado
 * @returns {Promise<{ id: string } | undefined>}
 */
export function buscarItemPorNome(tenantId, nome, exceto = null) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id
      FROM
        modulo_crm.catalogo_item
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
 * @param {{ nome: string, descricao: string | null, precoCentavos: number | null,
 *   aPartirDe: boolean, ativo: boolean }} dados
 * @returns {Promise<ItemRow>}
 */
export function criarItem(tenantId, { nome, descricao, precoCentavos, aPartirDe, ativo }) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      INSERT INTO
        modulo_crm.catalogo_item (tenant_id, nome, descricao, preco_centavos, a_partir_de, ativo)
      VALUES
        (${tenantId}::uuid, ${nome}, ${descricao}, ${precoCentavos}::integer, ${aPartirDe}, ${ativo})
      RETURNING
        id,
        nome,
        descricao,
        preco_centavos,
        a_partir_de,
        ativo,
        created_at,
        updated_at
    `.then(primeiro),
  );
}

/**
 * Grava o item inteiro (o service já juntou o que veio com o que existia).
 *
 * @param {string} tenantId
 * @param {string} itemId
 * @param {{ nome: string, descricao: string | null, precoCentavos: number | null,
 *   aPartirDe: boolean, ativo: boolean }} dados
 * @returns {Promise<ItemRow | undefined>}
 */
export function atualizarItem(
  tenantId,
  itemId,
  { nome, descricao, precoCentavos, aPartirDe, ativo },
) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      UPDATE modulo_crm.catalogo_item
      SET
        nome = ${nome},
        descricao = ${descricao},
        preco_centavos = ${precoCentavos}::integer,
        a_partir_de = ${aPartirDe},
        ativo = ${ativo},
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${itemId}::uuid
      RETURNING
        id,
        nome,
        descricao,
        preco_centavos,
        a_partir_de,
        ativo,
        created_at,
        updated_at
    `.then(primeiro),
  );
}

/**
 * @param {string} tenantId
 * @param {string} itemId
 * @returns {Promise<{ id: string } | undefined>}
 */
export function removerItem(tenantId, itemId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      DELETE FROM modulo_crm.catalogo_item
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${itemId}::uuid
      RETURNING
        id
    `.then(primeiro),
  );
}
