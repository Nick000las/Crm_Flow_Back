/**
 * @file Lê o texto público das etapas onde estão os negócios abertos de uma pessoa (S3-D05,
 * CRM-09). Só o texto público sai daqui: nem valor, dono, notas, título ou nome de etapa.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { CATEGORIAS_STATUS } from '../constants.js';

/**
 * Um item por negócio aberto (não arquivado, fora da lixeira) da pessoa, de qualquer funil.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{ texto: string | null }[]>}
 */
export function lerTextosDosNegociosAbertos(tenantId, pessoaId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        o.public_status_text AS texto
      FROM
        modulo_crm.crm_deal d
        LEFT JOIN modulo_crm.crm_option o ON o.tenant_id = d.tenant_id
        AND o.kind = 'status'
        AND o.pipeline_id = d.pipeline_id
        AND o.key = d.status
      WHERE
        d.tenant_id = ${tenantId}::uuid
        AND d.lead_id = ${pessoaId}::uuid
        AND d.status_category = ${CATEGORIAS_STATUS.ABERTO}
        AND d.deleted_at IS NULL
        AND d.archived_at IS NULL
    `,
  );
}
