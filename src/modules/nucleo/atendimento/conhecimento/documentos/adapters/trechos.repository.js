/**
 * @file ADAPTER: os trechos de um documento vistos pelo dono (validade por trecho) e a leitura da
 * trilha de auditoria dos documentos (S3-F07). Sempre pela RLS do tenant e com filtro explícito.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {{ id: string, posicao: number, pagina: number | null, texto: string, tokens: number,
 *   validoAte: Date | null }} TrechoSalvo
 * @typedef {{ id: string, documentoId: string, trechoId: string | null,
 *   posicaoDoTrecho: number | null, nome: string, campo: string, antes: string | null,
 *   depois: string | null, usuarioId: string | null, usuarioNome: string | null,
 *   criadaEm: Date, marca: string }} LinhaDaTrilha
 */

const COLUNAS_DO_TRECHO = Prisma.sql`
  id::text AS id,
  posicao,
  pagina,
  texto,
  tokens,
  valido_ate AS "validoAte"
`;

/**
 * @param {string} tenantId
 * @param {string} documentoId
 * @returns {Promise<TrechoSalvo[]>}  na ordem do documento
 */
export function listarTrechos(tenantId, documentoId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS_DO_TRECHO}
      FROM
        modulo_atendimento.trechos_conhecimento
      WHERE
        tenant_id = ${tenantId}::uuid
        AND documento_id = ${documentoId}::uuid
      ORDER BY
        posicao
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} documentoId
 * @param {string} trechoId
 * @returns {Promise<TrechoSalvo | null>}
 */
export function buscarTrecho(tenantId, documentoId, trechoId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {TrechoSalvo[]} */ (
      await tx.$queryRaw`
        SELECT
          ${COLUNAS_DO_TRECHO}
        FROM
          modulo_atendimento.trechos_conhecimento
        WHERE
          tenant_id = ${tenantId}::uuid
          AND documento_id = ${documentoId}::uuid
          AND id = ${trechoId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Grava a validade de um trecho e a linha da trilha, numa transação.
 *
 * @param {string} tenantId
 * @param {{ documentoId: string, trechoId: string, validoAte: Date | null }} mudanca
 * @param {{ usuarioId: string | null, nome: string, antes: string | null,
 *   depois: string | null }} auditoria
 * @returns {Promise<TrechoSalvo | null>}  `null`: o trecho sumiu (reprocessado ou excluído)
 */
export function gravarValidadeDoTrecho(tenantId, { documentoId, trechoId, validoAte }, auditoria) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {TrechoSalvo[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.trechos_conhecimento
        SET
          valido_ate = ${validoAte}::timestamptz
        WHERE
          tenant_id = ${tenantId}::uuid
          AND documento_id = ${documentoId}::uuid
          AND id = ${trechoId}::uuid
        RETURNING
          ${COLUNAS_DO_TRECHO}
      `
    );

    if (!linhas[0]) {
      return null;
    }

    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.documentos_conhecimento_auditoria (tenant_id, documento_id, trecho_id, nome, campo, antes, depois, usuario_id)
      VALUES
        (
          ${tenantId}::uuid,
          ${documentoId}::uuid,
          ${trechoId}::uuid,
          ${auditoria.nome},
          'validade',
          ${auditoria.antes},
          ${auditoria.depois},
          ${auditoria.usuarioId}::uuid
        )
    `;

    return linhas[0];
  });
}

/**
 * A trilha do tenant, da mais nova para a mais antiga. `marca` é o instante com toda a precisão do
 * banco (o `Date` do JavaScript perde os microssegundos e o cursor pularia linhas).
 *
 * @param {string} tenantId
 * @param {{ cursor: { marca: string, id: string } | null, limite: number }} pagina
 * @returns {Promise<LinhaDaTrilha[]>}
 */
export function listarTrilha(tenantId, { cursor, limite }) {
  const depoisDoCursor = cursor
    ? Prisma.sql`AND (a.created_at, a.id) < (${cursor.marca}::timestamptz, ${cursor.id}::uuid)`
    : Prisma.empty;

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        a.id::text AS id,
        a.documento_id::text AS "documentoId",
        a.trecho_id::text AS "trechoId",
        t.posicao AS "posicaoDoTrecho",
        a.nome,
        a.campo,
        a.antes,
        a.depois,
        u.id::text AS "usuarioId",
        u.nome AS "usuarioNome",
        a.created_at AS "criadaEm",
        a.created_at::text AS marca
      FROM
        modulo_atendimento.documentos_conhecimento_auditoria a
        LEFT JOIN modulo_atendimento.trechos_conhecimento t ON t.tenant_id = a.tenant_id
        AND t.id = a.trecho_id
        LEFT JOIN public.usuarios u ON u.tenant_id = a.tenant_id
        AND u.id = a.usuario_id
      WHERE
        a.tenant_id = ${tenantId}::uuid ${depoisDoCursor}
      ORDER BY
        a.created_at DESC,
        a.id DESC
      LIMIT
        ${limite}::int
    `,
  );
}
