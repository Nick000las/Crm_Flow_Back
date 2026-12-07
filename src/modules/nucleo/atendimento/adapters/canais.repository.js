/**
 * @file ADAPTER: leitura dos canais (`modulo_atendimento.canais`) pelo webhook, pelo job de mídia e
 * pelo adaptador de canal (C9).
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

/**
 * O que o adaptador de canal (C9) precisa para falar com a Meta: tipo,
 * estado, `phone_number_id`, `waba_id` (templates, C10) e o token ainda cifrado. Lido dentro do tenant
 * (RLS): canal de outro tenant ou inexistente devolve `null`.
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @returns {Promise<{ id: string, tipo: string, estado: string, phoneNumberId: string, wabaId: string | null, tokenCifrado: string | null } | null>}
 */
export function buscarCanalParaEnvio(tenantId, canalId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        id::text,
        tipo,
        estado,
        phone_number_id AS "phoneNumberId",
        waba_id AS "wabaId",
        token_cifrado AS "tokenCifrado"
      FROM
        modulo_atendimento.canais
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${canalId}::uuid
    `;

    return (
      /** @type {{ id: string, tipo: string, estado: string, phoneNumberId: string, wabaId: string | null, tokenCifrado: string | null }[]} */ (
        linhas
      )[0] ?? null
    );
  });
}
