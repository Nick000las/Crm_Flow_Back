/**
 * @file ADAPTER: sinais do guia de configuração (M3 da sprint de negócio) que vêm do CRM.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * Decisões do dono (11/12), uma por chave do registro do core
 * (`#core/onboarding/checklist.js`):
 *
 * - `funil_configurado`: algum pipeline com a marca de edição pelo usuário
 *   (`edited_at`, migration 0109). O padrão que o reconcile cria não conta;
 * - `campos_crm`: um campo personalizado (`system_key` nulo) ativo;
 * - `formulario_publicado`: um formulário ativo com versão publicada.
 *
 * @param {string} tenantId
 * @returns {Promise<Record<string, boolean>>}
 */
export function lerSinaisDeOnboarding(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [sinais] = await tx.$queryRaw`
      SELECT
        EXISTS (
          SELECT
            1
          FROM
            modulo_crm.crm_pipeline
          WHERE
            tenant_id = ${tenantId}::uuid
            AND edited_at IS NOT NULL
        ) AS funil_configurado,
        EXISTS (
          SELECT
            1
          FROM
            modulo_crm.crm_field
          WHERE
            tenant_id = ${tenantId}::uuid
            AND system_key IS NULL
            AND is_active
        ) AS campos_crm,
        EXISTS (
          SELECT
            1
          FROM
            modulo_crm.crm_form
          WHERE
            tenant_id = ${tenantId}::uuid
            AND is_active
            AND current_version_id IS NOT NULL
        ) AS formulario_publicado
    `;

    return sinais;
  });
}
