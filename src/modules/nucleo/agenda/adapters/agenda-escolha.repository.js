/**
 * @file ADAPTER: o que o bot pode escolher na agenda (S3-A05, AG-07). Lê, numa transação com
 * RLS, os serviços ativos e os recursos ativos com a unidade e os serviços que cada um atende.
 * Só leitura; o cadastro continua em `agenda-recursos.repository.js` e
 * `agenda-servicos.repository.js`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {{ id: string, nome: string, duracao_minutos: number }} ServicoDaEscolhaRow
 * @typedef {{ id: string, tipo: string, nome: string, unidade_id: string | null,
 *   unidade_ativa: boolean | null, servico_ids: string[] }} RecursoDaEscolhaRow
 */

/**
 * Serviços e recursos ativos do tenant (com teto, na ordem do nome).
 *
 * @param {string} tenantId
 * @param {{ servicosMaximo: number, recursosMaximo: number }} limites
 * @returns {Promise<{ servicos: ServicoDaEscolhaRow[], recursos: RecursoDaEscolhaRow[] }>}
 */
export function lerCatalogoDaEscolha(tenantId, { servicosMaximo, recursosMaximo }) {
  return getTenantClient(tenantId, async (tx) => {
    const servicos = await tx.$queryRaw`
      SELECT
        id,
        nome,
        duracao_minutos
      FROM
        modulo_agenda.servico
      WHERE
        tenant_id = ${tenantId}::uuid
        AND ativo
      ORDER BY
        lower(nome),
        id
      LIMIT
        ${servicosMaximo}
    `;
    const recursos = await tx.$queryRaw`
      SELECT
        r.id,
        r.tipo,
        r.nome,
        r.unidade_id,
        u.ativo AS unidade_ativa,
        COALESCE(
          array_agg(sr.servico_id) FILTER (
            WHERE
              sr.servico_id IS NOT NULL
          ),
          '{}'
        )::TEXT[] AS servico_ids
      FROM
        modulo_agenda.recurso r
        LEFT JOIN modulo_agenda.recurso u ON u.tenant_id = r.tenant_id
        AND u.id = r.unidade_id
        LEFT JOIN modulo_agenda.servico_recurso sr ON sr.tenant_id = r.tenant_id
        AND sr.recurso_id = r.id
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.ativo
      GROUP BY
        r.id,
        r.tipo,
        r.nome,
        r.unidade_id,
        u.ativo
      ORDER BY
        lower(r.nome),
        r.id
      LIMIT
        ${recursosMaximo}
    `;

    return { servicos, recursos };
  });
}
