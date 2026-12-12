/**
 * @file ADAPTER: o que o PDF do orçamento lê fora do orçamento (S2-D03): a marca do tenant
 * (`public.tenants`, fora do RLS: client admin com o id explícito), a pessoa do negócio (nome e
 * empresa, sem CPF nem contato) e a linha do `audit_log` do download. Só lê e grava; não decide.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * @param {string} tenantId
 * @returns {Promise<{ nome: string, temaJson: unknown, fusoHorario: string } | null>}
 */
export function buscarMarcaDoTenant(tenantId) {
  return getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { nome: true, temaJson: true, fusoHorario: true },
  });
}

/**
 * Nome e empresa da pessoa do negócio. Nada além disso: o PDF não leva CPF, telefone nem e-mail.
 *
 * @param {string} tenantId
 * @param {string} dealId
 * @returns {Promise<{ nome: string | null, empresa: string | null } | undefined>}
 */
export function buscarPessoaDoNegocio(tenantId, dealId) {
  return getTenantClient(tenantId, async (tx) => {
    const [pessoa] = await tx.$queryRaw`
      SELECT
        l.nome,
        l.empresa
      FROM
        modulo_crm.crm_deal d
        JOIN modulo_crm.leads l ON l.tenant_id = d.tenant_id
        AND l.id = d.lead_id
      WHERE
        d.tenant_id = ${tenantId}::uuid
        AND d.id = ${dealId}::uuid
    `;

    return pessoa;
  });
}

/**
 * Auditoria leve do download: quem, qual orçamento e números; nunca o conteúdo do PDF.
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string | null, acao: string, entidade: string, entidadeId: string,
 *   detalhes: Record<string, unknown> }} registro
 */
export function registrarDownloadDoPdf(
  tenantId,
  { usuarioId, acao, entidade, entidadeId, detalhes },
) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        audit_log (tenant_id, usuario_id, acao, entidade, entidade_id, detalhes)
      VALUES
        (
          ${tenantId}::uuid,
          ${usuarioId}::uuid,
          ${acao},
          ${entidade},
          ${entidadeId}::uuid,
          ${JSON.stringify(detalhes)}::jsonb
        )
    `,
  );
}
