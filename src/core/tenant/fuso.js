/**
 * @file O fuso horário do tenant, para quem calcula "hoje" e dias civis (ex.: o financeiro, M7.1).
 */
import { getAdminClient } from '#core/db/tenantClient.js';
import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';
import { normalizarFusoHorario } from '#shared/validators/index.js';

/**
 * O fuso gravado, ou o padrão se ele falta ou não vale (normalizar um valor vazio cairia no fuso
 * do servidor).
 *
 * @param {string | null | undefined} gravado
 * @returns {string}
 */
export function fusoOuPadrao(gravado) {
  return (gravado && normalizarFusoHorario(gravado)) || FUSO_HORARIO_PADRAO;
}

/**
 * O fuso gravado no tenant, ou o padrão se ele não vale (um fuso ruim não pode derrubar a conta).
 * `public.tenants` não é lida pelo papel do tenant: vai pelo cliente administrativo.
 *
 * @param {string} tenantId
 * @returns {Promise<string>}
 */
export async function fusoDoTenant(tenantId) {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { fusoHorario: true },
  });

  return fusoOuPadrao(tenant?.fusoHorario);
}
