/**
 * @file Lê quem é o responsável de uma pessoa no CRM (a carteira), para o roteamento do
 * atendimento (S3-C01): o dono do negócio aberto mais recente e o responsável da pessoa.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { CATEGORIAS_STATUS } from '../constants.js';

/**
 * O dono do negócio aberto (não arquivado, fora da lixeira, com dono) mais recente da pessoa e o
 * responsável da pessoa, se a pessoa existe fora da lixeira e não foi anonimizada. Pessoa que não
 * existe: os dois `null`.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{ donoDoNegocioId: string | null, responsavelDaPessoaId: string | null }>}
 */
export function lerResponsaveisDaPessoa(tenantId, pessoaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          l.usuario_responsavel_id::text AS "responsavelDaPessoaId",
          (
            SELECT
              d.owner_id::text
            FROM
              modulo_crm.crm_deal d
            WHERE
              d.tenant_id = l.tenant_id
              AND d.lead_id = l.id
              AND d.status_category = ${CATEGORIAS_STATUS.ABERTO}
              AND d.deleted_at IS NULL
              AND d.archived_at IS NULL
              AND d.owner_id IS NOT NULL
            ORDER BY
              d.updated_at DESC,
              d.id DESC
            LIMIT
              1
          ) AS "donoDoNegocioId"
        FROM
          modulo_crm.leads l
        WHERE
          l.tenant_id = ${tenantId}::uuid
          AND l.id = ${pessoaId}::uuid
          AND l.deleted_at IS NULL
          AND l.anonimizado_em IS NULL
      `
    );

    return linhas[0] ?? { donoDoNegocioId: null, responsavelDaPessoaId: null };
  });
}
