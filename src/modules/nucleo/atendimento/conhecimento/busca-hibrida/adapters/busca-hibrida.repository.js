/**
 * @file ADAPTER: as duas consultas da busca híbrida (S2-C03) nos trechos da base de
 * conhecimento (0121 + 0160): por vetor (cosseno, HNSW) e por texto (tsvector português, GIN),
 * só do tenant e só de documento ativo; e o "tem documento ativo?" que deixa pular a busca.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * Tudo passa por `getTenantClient` (RLS) E filtra `tenant_id` explicitamente (teste 9 do plano).
 * Documento ativo: sem erro, não arquivado e dentro da validade; trecho dentro da validade
 * própria (as duas validades são do S2-C05; nulas = sem prazo). Nada aqui loga texto.
 *
 * @typedef {{ trechoId: string, documentoId: string, titulo: string, categoria: string | null,
 *   posicao: number, pagina: number | null, texto: string }} LinhaDoTrecho
 */

/** @param {number[]} vetor */
const textoDoVetor = (vetor) => `[${vetor.join(',')}]`;

/**
 * @param {string} tenantId
 * @param {Date} agora
 */
const somenteAtivos = (tenantId, agora) => Prisma.sql`
  t.tenant_id = ${tenantId}::uuid
  AND d.tenant_id = ${tenantId}::uuid
  AND d.estado <> 'erro'
  AND d.arquivado_em IS NULL
  AND (d.valido_ate IS NULL OR d.valido_ate > ${agora}::timestamptz)
  AND (t.valido_ate IS NULL OR t.valido_ate > ${agora}::timestamptz)
`;

/**
 * O tenant tem ao menos um trecho de documento ativo?
 *
 * @param {string} tenantId
 * @param {Date} agora
 * @returns {Promise<boolean>}
 */
export function temTrechosAtivos(tenantId, agora) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ existe: boolean }[]} */ (
      await tx.$queryRaw`
        SELECT
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.trechos_conhecimento t
              JOIN modulo_atendimento.documentos_conhecimento d ON d.tenant_id = t.tenant_id
              AND d.id = t.documento_id
            WHERE
              ${somenteAtivos(tenantId, agora)}
          ) AS existe
      `
    );

    return Array.isArray(linhas) && linhas[0]?.existe === true;
  });
}

/**
 * Os dois rankings numa transação só (uma conexão). Sem vetor: só o textual; sem consulta
 * textual: só o vetorial. Cada um devolve até `limite` linhas, do melhor para o pior.
 *
 * @param {string} tenantId
 * @param {{ vetor: number[] | null, consulta: string | null, limite: number,
 *   efSearch: number, agora: Date }} pedido
 * @returns {Promise<{ porVetor: (LinhaDoTrecho & { similaridade: number })[],
 *   porTexto: (LinhaDoTrecho & { relevancia: number })[] }>}
 */
export function buscarCandidatos(tenantId, { vetor, consulta, limite, efSearch, agora }) {
  return getTenantClient(tenantId, async (tx) => {
    let porVetor = [];
    let porTexto = [];

    if (vetor) {
      // pgvector 0.8+: continua varrendo o grafo até achar `limite` trechos que passam no filtro.
      await tx.$queryRaw`
        SELECT
          set_config('hnsw.iterative_scan', 'relaxed_order', TRUE),
          set_config('hnsw.ef_search', ${String(efSearch)}, TRUE)
      `;

      porVetor = await tx.$queryRaw`
        WITH
          candidatos AS MATERIALIZED (
            SELECT
              t.id,
              t.documento_id,
              t.posicao,
              t.pagina,
              t.texto,
              d.nome,
              d.categoria,
              t.embedding <=> ${textoDoVetor(vetor)}::vector AS distancia
            FROM
              modulo_atendimento.trechos_conhecimento t
              JOIN modulo_atendimento.documentos_conhecimento d ON d.tenant_id = t.tenant_id
              AND d.id = t.documento_id
            WHERE
              ${somenteAtivos(tenantId, agora)}
            ORDER BY
              t.embedding <=> ${textoDoVetor(vetor)}::vector
            LIMIT
              ${limite}::int
          )
        SELECT
          id::text AS "trechoId",
          documento_id::text AS "documentoId",
          nome AS titulo,
          categoria,
          posicao,
          pagina,
          texto,
          (1 - distancia)::float8 AS similaridade
        FROM
          candidatos
        ORDER BY
          distancia,
          documento_id,
          posicao
      `;
    }

    if (consulta) {
      porTexto = await tx.$queryRaw`
        SELECT
          t.id::text AS "trechoId",
          t.documento_id::text AS "documentoId",
          d.nome AS titulo,
          d.categoria,
          t.posicao,
          t.pagina,
          t.texto,
          ts_rank_cd(t.busca, q.consulta, 1)::float8 AS relevancia
        FROM
          modulo_atendimento.trechos_conhecimento t
          JOIN modulo_atendimento.documentos_conhecimento d ON d.tenant_id = t.tenant_id
          AND d.id = t.documento_id
          CROSS JOIN to_tsquery('portuguese'::regconfig, ${consulta}) AS q (consulta)
        WHERE
          ${somenteAtivos(tenantId, agora)}
          AND t.busca @@ q.consulta
        ORDER BY
          relevancia DESC,
          t.documento_id,
          t.posicao
        LIMIT
          ${limite}::int
      `;
    }

    return { porVetor, porTexto };
  });
}
