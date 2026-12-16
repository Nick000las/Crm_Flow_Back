/**
 * @file ADAPTER: o catálogo estruturado (S2-AJ02) sobre `modulo_crm.catalogo_item` (0090 + 0183) e a
 * trilha `modulo_crm.catalogo_item_auditoria` (0184). Toda leitura e escrita passa por
 * `getTenantClient` (RLS) e ainda filtra `tenant_id`. As operações recebem o `tx` da transação
 * que `comCatalogo` abre: o service grava o item e a auditoria juntos.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/** @typedef {import('@prisma/client').Prisma.TransactionClient} Tx */

const PRIMEIRO = 0;

const COLUNAS = Prisma.sql`
  id::text,
  nome,
  descricao,
  preco_centavos,
  a_partir_de,
  ativo,
  created_at,
  updated_at,
  tipo,
  codigo,
  categoria,
  descricao_curta,
  moeda,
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
  updated_by::text,
  politica_preco,
  midias::text[] AS midias
`;

/** Escapa `%`, `_` e `\` para a busca por trecho ser literal. @param {string} busca */
function trechoLiteral(busca) {
  return `%${busca.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`;
}

/**
 * Abre a transação do tenant (RLS) para o caso de uso.
 *
 * @template T
 * @param {string} tenantId
 * @param {(tx: Tx) => Promise<T>} callback
 * @returns {Promise<T>}
 */
export function comCatalogo(tenantId, callback) {
  return getTenantClient(tenantId, callback);
}

/**
 * A lista filtrada, por `ordem` e nome. Pede uma linha a mais que o `limite` (corte).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ busca?: string, tipo?: string, categoria?: string, ativo?: boolean | null,
 *   arquivado?: boolean | null, ids?: string[] | null, limite: number }} filtro
 * @returns {Promise<Record<string, any>[]>}
 */
export function listarItensEstruturados(
  tx,
  tenantId,
  { busca, tipo, categoria, ativo = null, arquivado = null, ids = null, limite },
) {
  const trecho = busca ? trechoLiteral(busca) : null;

  return tx.$queryRaw`
    SELECT
      ${COLUNAS}
    FROM
      modulo_crm.catalogo_item
    WHERE
      tenant_id = ${tenantId}::uuid
      AND (
        ${ativo}::boolean IS NULL
        OR ativo = ${ativo}::boolean
      )
      AND (
        ${arquivado}::boolean IS NULL
        OR (arquivado_em IS NOT NULL) = ${arquivado}::boolean
      )
      AND (
        ${tipo ?? null}::text IS NULL
        OR tipo = ${tipo ?? null}::text
      )
      AND (
        ${categoria ?? null}::text IS NULL
        OR lower(categoria) = lower(${categoria ?? null}::text)
      )
      AND (
        ${ids}::UUID[] IS NULL
        OR id = ANY (${ids}::UUID[])
      )
      AND (
        ${trecho}::text IS NULL
        OR nome ILIKE ${trecho}::text
        OR codigo ILIKE ${trecho}::text
        OR categoria ILIKE ${trecho}::text
        OR descricao_curta ILIKE ${trecho}::text
        OR descricao ILIKE ${trecho}::text
      )
    ORDER BY
      ordem,
      lower(nome),
      id
    LIMIT
      ${limite + 1}
  `;
}

/**
 * Quantos itens a empresa tem (todos os estados: o teto conta arquivados).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @returns {Promise<number>}
 */
export async function contarItens(tx, tenantId) {
  const [{ total }] = await tx.$queryRaw`
    SELECT
      count(*)::int AS total
    FROM
      modulo_crm.catalogo_item
    WHERE
      tenant_id = ${tenantId}::uuid
  `;

  return total;
}

/**
 * As categorias em uso, para o filtro da tela.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @returns {Promise<string[]>}
 */
export async function listarCategorias(tx, tenantId) {
  const linhas = await tx.$queryRaw`
    SELECT DISTINCT
      categoria
    FROM
      modulo_crm.catalogo_item
    WHERE
      tenant_id = ${tenantId}::uuid
      AND categoria IS NOT NULL
    ORDER BY
      categoria
  `;

  return linhas.map((linha) => linha.categoria);
}

/**
 * Um item; com `travar`, segura a linha até o fim da transação (edição concorrente).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} itemId
 * @param {{ travar?: boolean }} [opcoes]
 * @returns {Promise<Record<string, any> | undefined>}
 */
export async function buscarItemEstruturado(tx, tenantId, itemId, { travar = false } = {}) {
  const linhas = travar
    ? await tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_crm.catalogo_item
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${itemId}::uuid
      FOR UPDATE
    `
    : await tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_crm.catalogo_item
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${itemId}::uuid
    `;

  return linhas[PRIMEIRO];
}

/**
 * Todos os itens com o nome ou o código (sem diferenciar maiúscula), exceto um.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ nome: string, codigo: string | null, exceto?: string | null }} chaves
 * @returns {Promise<{ id: string, nome: string, codigo: string | null }[]>}
 */
export function buscarConflitos(tx, tenantId, { nome, codigo, exceto = null }) {
  return tx.$queryRaw`
    SELECT
      id::text,
      nome,
      codigo
    FROM
      modulo_crm.catalogo_item
    WHERE
      tenant_id = ${tenantId}::uuid
      AND (
        lower(nome) = lower(${nome})
        OR (
          ${codigo}::text IS NOT NULL
          AND lower(codigo) = lower(${codigo}::text)
        )
      )
      AND (
        ${exceto}::uuid IS NULL
        OR id <> ${exceto}::uuid
      )
  `;
}

/**
 * As chaves de todos os itens (id, nome, código e versão), para casar as linhas da importação.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @returns {Promise<{ id: string, nome: string, codigo: string | null, versao: number }[]>}
 */
export function listarChavesDosItens(tx, tenantId) {
  return tx.$queryRaw`
    SELECT
      id::text,
      nome,
      codigo,
      versao
    FROM
      modulo_crm.catalogo_item
    WHERE
      tenant_id = ${tenantId}::uuid
  `;
}

/**
 * As colunas do item já mapeadas (`colunasDoCorpo`): nome, tipo, codigo, categoria,
 * descricaoCurta, descricao, precoCentavos, aPartirDe, unidade, especialCentavos, especialInicio,
 * especialFim, composicao (JSON em texto), prazoTexto, prazoValor, prazoUnidade, ativo e ordem.
 *
 * @typedef {Record<string, any>} Colunas
 */

/**
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {Colunas} c
 * @param {string | null} usuarioId
 * @returns {Promise<Record<string, any>>}
 */
export async function inserirItemEstruturado(tx, tenantId, c, usuarioId) {
  const linhas = await tx.$queryRaw`
    INSERT INTO
      modulo_crm.catalogo_item (
        tenant_id,
        nome,
        tipo,
        codigo,
        categoria,
        descricao_curta,
        descricao,
        preco_centavos,
        a_partir_de,
        unidade,
        preco_especial_centavos,
        preco_especial_inicio,
        preco_especial_fim,
        composicao,
        prazo_texto,
        prazo_valor,
        prazo_unidade,
        ativo,
        ordem,
        updated_by,
        politica_preco,
        midias
      )
    VALUES
      (
        ${tenantId}::uuid,
        ${c.nome},
        ${c.tipo},
        ${c.codigo},
        ${c.categoria},
        ${c.descricaoCurta},
        ${c.descricao},
        ${c.precoCentavos}::integer,
        ${c.aPartirDe},
        ${c.unidade},
        ${c.especialCentavos}::integer,
        ${c.especialInicio}::timestamptz,
        ${c.especialFim}::timestamptz,
        ${c.composicao}::jsonb,
        ${c.prazoTexto},
        ${c.prazoValor}::integer,
        ${c.prazoUnidade},
        ${c.ativo},
        ${c.ordem}::integer,
        ${usuarioId}::uuid,
        COALESCE(${c.politicaPreco}::text, 'mostrar'),
        COALESCE(${c.midias}::UUID[], '{}'::UUID[])
      )
    RETURNING
      ${COLUNAS}
  `;

  return linhas[PRIMEIRO];
}

/**
 * Grava o item inteiro. O trigger da 0183 sobe a `versao` quando algo mudou.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} itemId
 * @param {Colunas} c
 * @param {string | null} usuarioId
 * @returns {Promise<Record<string, any> | undefined>}
 */
export async function gravarItemEstruturado(tx, tenantId, itemId, c, usuarioId) {
  const linhas = await tx.$queryRaw`
    UPDATE modulo_crm.catalogo_item
    SET
      nome = ${c.nome},
      tipo = ${c.tipo},
      codigo = ${c.codigo},
      categoria = ${c.categoria},
      descricao_curta = ${c.descricaoCurta},
      descricao = ${c.descricao},
      preco_centavos = ${c.precoCentavos}::integer,
      a_partir_de = ${c.aPartirDe},
      unidade = ${c.unidade},
      preco_especial_centavos = ${c.especialCentavos}::integer,
      preco_especial_inicio = ${c.especialInicio}::timestamptz,
      preco_especial_fim = ${c.especialFim}::timestamptz,
      composicao = ${c.composicao}::jsonb,
      prazo_texto = ${c.prazoTexto},
      prazo_valor = ${c.prazoValor}::integer,
      prazo_unidade = ${c.prazoUnidade},
      ativo = CASE
        WHEN arquivado_em IS NULL THEN ${c.ativo}
        ELSE FALSE
      END,
      ordem = ${c.ordem}::integer,
      politica_preco = COALESCE(${c.politicaPreco}::text, politica_preco),
      midias = COALESCE(${c.midias}::UUID[], midias),
      updated_by = ${usuarioId}::uuid,
      updated_at = CURRENT_TIMESTAMP
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${itemId}::uuid
    RETURNING
      ${COLUNAS}
  `;

  return linhas[PRIMEIRO];
}

/**
 * Arquiva (`ativo = false` + data) ou desarquiva (continua inativo).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} itemId
 * @param {{ arquivar: boolean, usuarioId: string | null }} mudanca
 * @returns {Promise<Record<string, any> | undefined>}
 */
export async function marcarArquivado(tx, tenantId, itemId, { arquivar, usuarioId }) {
  const linhas = await tx.$queryRaw`
    UPDATE modulo_crm.catalogo_item
    SET
      ativo = FALSE,
      arquivado_em = CASE
        WHEN ${arquivar} THEN COALESCE(arquivado_em, CURRENT_TIMESTAMP)
        ELSE NULL
      END,
      updated_by = ${usuarioId}::uuid,
      updated_at = CURRENT_TIMESTAMP
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${itemId}::uuid
    RETURNING
      ${COLUNAS}
  `;

  return linhas[PRIMEIRO];
}

/**
 * Uma linha na trilha (append-only).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ itemId: string, nome: string, acao: string, versao: number, campos: string[],
 *   usuarioId: string | null }} evento
 */
export function registrarAuditoriaDoCatalogo(
  tx,
  tenantId,
  { itemId, nome, acao, versao, campos, usuarioId },
) {
  return tx.$executeRaw`
    INSERT INTO
      modulo_crm.catalogo_item_auditoria (tenant_id, catalogo_item_id, nome, acao, versao, campos, usuario_id)
    VALUES
      (
        ${tenantId}::uuid,
        ${itemId}::uuid,
        ${nome},
        ${acao},
        ${versao}::integer,
        ${campos}::TEXT[],
        ${usuarioId}::uuid
      )
  `;
}

/**
 * A trilha de um item, mais recente primeiro.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} itemId
 * @param {number} limite
 * @returns {Promise<{ id: string, acao: string, versao: number, campos: string[],
 *   usuario_id: string | null, created_at: Date }[]>}
 */
export function listarAuditoriaDoItem(tx, tenantId, itemId, limite) {
  return tx.$queryRaw`
    SELECT
      id::text,
      acao,
      versao,
      campos,
      usuario_id::text,
      created_at
    FROM
      modulo_crm.catalogo_item_auditoria
    WHERE
      tenant_id = ${tenantId}::uuid
      AND catalogo_item_id = ${itemId}::uuid
    ORDER BY
      created_at DESC,
      id
    LIMIT
      ${limite}
  `;
}
