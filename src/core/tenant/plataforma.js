/**
 * @file O tenant da própria plataforma (`plataforma-interna`, `scripts/create-master.js`): a casa
 * da equipe interna e do financeiro da Matiz (M7.3).
 */
import { getAdminClient } from '#core/db/tenantClient.js';

const SUBDOMINIO_PADRAO = 'plataforma-interna';

/**
 * O id do tenant da plataforma, ou `null` se ele não existe. O subdomínio pode ser trocado por
 * `PLATFORM_TENANT_SUBDOMAIN` (ambientes e testes).
 *
 * @returns {Promise<string | null>}
 */
export async function idDoTenantDaPlataforma() {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { subdomain: process.env.PLATFORM_TENANT_SUBDOMAIN || SUBDOMINIO_PADRAO },
    select: { id: true },
  });

  return tenant?.id ?? null;
}
