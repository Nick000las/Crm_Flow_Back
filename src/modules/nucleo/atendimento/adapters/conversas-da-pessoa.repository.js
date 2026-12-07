/**
 * @file ADAPTER: as conversas não resolvidas de uma pessoa do CRM (S1-B11), para avisar o inbox.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { STATUS_DA_CONVERSA } from '../constants.js';

/**
 * Ids das conversas `aberta` ou `pausada` ligadas à pessoa, pela RLS do tenant.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<string[]>}
 */
export function listarConversasAbertasDaPessoa(tenantId, pessoaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        id::text AS id
      FROM
        modulo_atendimento.conversas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id = ${pessoaId}::uuid
        AND status <> ${STATUS_DA_CONVERSA.RESOLVIDA}
    `;

    return linhas.map((linha) => linha.id);
  });
}
