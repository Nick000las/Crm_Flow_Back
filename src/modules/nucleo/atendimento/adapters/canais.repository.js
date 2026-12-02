/**
 * @file ADAPTER: leitura dos canais (`modulo_atendimento.canais`) pelo webhook e pelo job de mídia.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * ADAPTER: leitura dos canais (`modulo_atendimento.canais`) pelo webhook e
 * pelo job de mídia.
 */

/**
 * O canal do número, pelo `phone_number_id` da Meta. É a única leitura sem
 * tenant do atendimento (cliente admin, que ignora a RLS): o webhook chega
 * sem tenant e só daqui sai qual é. Devolve o mínimo; o resto é lido já
 * dentro do tenant.
 *
 * @param {string} phoneNumberId
 * @returns {Promise<{ id: string, tenantId: string, estado: string } | null>}
 */
export async function buscarCanalPorNumero(phoneNumberId) {
  const linhas = await getAdminClient().$queryRaw`
    SELECT
      id::text,
      tenant_id::text AS "tenantId",
      estado
    FROM
      modulo_atendimento.canais
    WHERE
      phone_number_id = ${phoneNumberId}
  `;

  return /** @type {{ id: string, tenantId: string, estado: string }[]} */ (linhas)[0] ?? null;
}

/**
 * O token de acesso do canal, ainda cifrado (`canais.token_cifrado`).
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @returns {Promise<string | null>}
 */
export function buscarTokenCifradoDoCanal(tenantId, canalId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        token_cifrado AS "tokenCifrado"
      FROM
        modulo_atendimento.canais
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${canalId}::uuid
    `;

    return /** @type {{ tokenCifrado: string | null }[]} */ (linhas)[0]?.tokenCifrado ?? null;
  });
}
