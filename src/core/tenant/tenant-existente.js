/**
 * @file Tenant que precisa existir: o 404 padrão, a busca e a trava da linha
 * (`FOR NO KEY UPDATE`) que serializa mudanças concorrentes no mesmo tenant.
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/** @param {string} tenantId */
export function erroTenantNaoEncontrado(tenantId) {
  return new AppError({
    statusCode: HTTP_STATUS.NOT_FOUND,
    code: ERROR_CODES.RESOURCE_NOT_FOUND,
    message: `Tenant com ID "${tenantId}" não encontrado`,
  });
}

/**
 * @param {import('@prisma/client').PrismaClient | import('@prisma/client').Prisma.TransactionClient} prisma
 * @param {string} tenantId
 */
export async function buscarTenantOuFalhar(prisma, tenantId) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });

  if (!tenant) {
    throw erroTenantNaoEncontrado(tenantId);
  }

  return tenant;
}

/**
 * Trava a linha do tenant até o fim da transação: mudanças concorrentes no
 * mesmo tenant entram em fila (duas trocas não gravam o mesmo `de` no
 * histórico; o segundo pagamento de um clique duplo vê o primeiro). 404 se o
 * tenant não existe. `NO KEY UPDATE` (o mesmo lock do UPDATE do tenant) não
 * barra os INSERTs das tabelas filhas, que só tomam `KEY SHARE` pela FK.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 */
export async function travarTenantOuFalhar(tx, tenantId) {
  await tx.$queryRaw`
    SELECT
      id
    FROM
      public.tenants
    WHERE
      id = ${tenantId}::uuid
    FOR NO KEY UPDATE
  `;

  return buscarTenantOuFalhar(tx, tenantId);
}
