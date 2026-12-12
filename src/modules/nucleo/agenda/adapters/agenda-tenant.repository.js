/**
 * @file ADAPTER: o fuso horário do tenant (`public.tenants`, fora do RLS: client admin com o
 * id explícito, como as flags e o forecast do CRM).
 */
import { getAdminClient } from '#core/db/tenantClient.js';

/**
 * @param {string} tenantId
 * @returns {Promise<string | null>}  nome IANA, ou `null` se o tenant não existe
 */
export async function buscarFusoDoTenant(tenantId) {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { fusoHorario: true },
  });

  return tenant?.fusoHorario ?? null;
}
