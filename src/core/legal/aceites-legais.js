/**
 * @file Aceite dos documentos legais (M2 da sprint de negócio): o usuário aceita a versão
 * vigente; o registro é append-only e sobrevive à exclusão do tenant (migration 0107).
 */
import { getAdminClient } from '#core/db/tenantClient.js';
import { AppError } from '#core/errors/app-error.js';
import { VERSOES_VIGENTES } from '#core/legal/documentos-legais.js';
import {
  aceitePorUsuario,
  filtroDoAceite,
  invalidarPendenciasLegais,
} from '#core/legal/portao-legal.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * Decisões do dono (11/12): só a versão vigente se aceita; a privacidade
 * cada usuário aceita por si, os contratos um DONO aceita pelo tenant; o
 * registro guarda IP e user-agent e as cópias do nome do tenant e do
 * e-mail. O papel gravado e a conferência de DONO vêm do banco, não do
 * token (que pode ter até 15 min).
 */

/** @param {string} message */
const proibido = (message) =>
  new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, code: ERROR_CODES.FORBIDDEN, message });

/**
 * Aceita a versão vigente de um documento. Idempotente: aceitar de novo (ou
 * dois cliques juntos) devolve o aceite que já existe, com `criado: false`.
 * 404 se o documento não existe; 409 se não é a versão vigente; 403 para
 * o MASTER e para quem não é DONO num contrato.
 *
 * @param {{ tenantId: string | null, userId: string, role: string, documentoId: string,
 *   ip?: string | null, userAgent?: string | null }} pedido
 */
export async function aceitarDocumentoLegal({
  tenantId,
  userId,
  role,
  documentoId,
  ip = null,
  userAgent = null,
}) {
  if (role === ROLES.MASTER || !tenantId) {
    throw proibido('O MASTER não aceita documentos legais');
  }

  const prisma = getAdminClient();
  const [documento] = await prisma.$queryRaw`
    SELECT
      d.tipo,
      d.versao,
      v.id IS NOT NULL AS vigente
    FROM
      public.documentos_legais d
      LEFT JOIN (${VERSOES_VIGENTES}) v ON v.id = d.id
    WHERE
      d.id = ${documentoId}::uuid
  `;

  if (!documento) {
    throw new AppError({
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
      message: 'Documento legal não encontrado',
    });
  }

  if (!documento.vigente) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: 'Esta não é a versão vigente do documento',
    });
  }

  const porUsuario = aceitePorUsuario(documento.tipo);
  const proibidoAoPapel = proibido('Só o dono da conta aceita este documento');

  if (!porUsuario && role !== ROLES.DONO) {
    throw proibidoAoPapel;
  }

  // O índice único parcial barra o segundo aceite da mesma versão (do
  // usuário ou do tenant); quem perde a corrida não grava e lê o do outro.
  const [inserido] = await prisma.$queryRaw`
    INSERT INTO
      public.aceites_legais (
        documento_id,
        tipo,
        alvo_tenant_id,
        tenant_nome,
        usuario_id,
        usuario_email,
        papel,
        ip,
        user_agent
      )
    SELECT
      ${documentoId}::uuid,
      ${documento.tipo},
      t.id,
      t.nome,
      u.id,
      u.email,
      u.role,
      ${ip}::varchar,
      ${userAgent}::varchar
    FROM
      public.usuarios u
      JOIN public.tenants t ON t.id = u.tenant_id
    WHERE
      u.id = ${userId}::uuid
      AND u.tenant_id = ${tenantId}::uuid
      AND u.ativo
      AND u.role IN (${ROLES.DONO}, ${ROLES.OPERADOR})
      AND (
        ${porUsuario}
        OR u.role = ${ROLES.DONO}
      )
    ON CONFLICT DO NOTHING
    RETURNING
      aceito_em AS "aceitoEm"
  `;

  const comum = { documentoId, tipo: documento.tipo, versao: documento.versao };

  if (inserido) {
    await invalidarPendenciasLegais({ tenantId, userId, tipo: documento.tipo });

    return { aceite: { ...comum, aceitoEm: inserido.aceitoEm }, criado: true };
  }

  const [existente] = await prisma.$queryRaw`
    SELECT
      a.aceito_em AS "aceitoEm"
    FROM
      public.aceites_legais a
    WHERE
      a.documento_id = ${documentoId}::uuid
      AND ${filtroDoAceite(porUsuario, { tenantId, userId })}
  `;

  // Nada gravado e nada antes: o usuário não está ativo, ou o banco já não o
  // tem como DONO.
  if (!existente) {
    throw proibidoAoPapel;
  }

  return { aceite: { ...comum, aceitoEm: existente.aceitoEm }, criado: false };
}

/**
 * Os aceites de um tenant para o painel (MASTER), do mais recente ao mais
 * antigo; continuam depois da exclusão do tenant.
 *
 * @param {string} tenantId
 */
export function listarAceitesDoTenant(tenantId) {
  return getAdminClient().$queryRaw`
    SELECT
      a.id::text,
      a.documento_id::text AS "documentoId",
      a.tipo,
      d.versao,
      a.tenant_nome AS "tenantNome",
      a.usuario_id::text AS "usuarioId",
      a.usuario_email AS "usuarioEmail",
      a.papel,
      a.ip,
      a.user_agent AS "userAgent",
      a.aceito_em AS "aceitoEm"
    FROM
      public.aceites_legais a
      JOIN public.documentos_legais d ON d.id = a.documento_id
    WHERE
      a.alvo_tenant_id = ${tenantId}::uuid
    ORDER BY
      a.aceito_em DESC
  `;
}
