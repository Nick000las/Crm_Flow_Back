/**
 * @file ADAPTER: a logo do tenant em `public.tenants.tema_json.logo` (data URI), a mesma chave que
 * o PDF do orçamento lê. Só grava a chave `logo`: as demais do tema (cores, terminologia) ficam
 * como estão, em UPDATE atômico no próprio banco. Tabela fora do RLS: client admin com o id do
 * token, como a marca do PDF.
 */
import { getAdminClient } from '#core/db/tenantClient.js';

/**
 * @param {string} tenantId
 * @returns {Promise<unknown>} o `tema_json` gravado (ou null se o tenant não existe)
 */
export async function buscarTemaDoTenant(tenantId) {
  const linha = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { temaJson: true },
  });

  return linha?.temaJson ?? null;
}

/**
 * Grava `tema.logo` sem tocar nas outras chaves. Tema que não é objeto JSON vira `{ logo }`.
 *
 * @param {string} tenantId
 * @param {string} dataUri  já validada pelo service
 */
export function gravarLogoNoTema(tenantId, dataUri) {
  return getAdminClient().$executeRaw`
    UPDATE tenants
    SET
      tema_json = jsonb_set(
        CASE
          WHEN jsonb_typeof(tema_json) = 'object' THEN tema_json
          ELSE '{}'::jsonb
        END,
        '{logo}',
        to_jsonb(${dataUri}::text)
      )
    WHERE
      id = ${tenantId}::uuid
  `;
}

/**
 * Tira `tema.logo` e deixa as outras chaves do tema.
 *
 * @param {string} tenantId
 */
export function removerLogoDoTema(tenantId) {
  return getAdminClient().$executeRaw`
    UPDATE tenants
    SET
      tema_json = tema_json - 'logo'
    WHERE
      id = ${tenantId}::uuid
      AND jsonb_typeof(tema_json) = 'object'
  `;
}
