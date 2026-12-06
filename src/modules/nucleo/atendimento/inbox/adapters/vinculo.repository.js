/**
 * @file ADAPTER: leitura e gravação do vínculo manual da conversa e do contato à pessoa do CRM
 * (S1-E06). Só grava onde ainda não há pessoa; a regra de quem pode mexer fica no service.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

const PRIMEIRA_LINHA = 0;

/**
 * A conversa com o contato e as pessoas já ligadas a cada um (ou `null`), pela RLS do tenant.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<{ id: string, contatoId: string, responsavelId: string | null, leadId: string | null, contatoLeadId: string | null } | null>}
 */
export function buscarConversaParaVinculo(tenantId, conversaId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        v.id::text AS id,
        v.contato_id::text AS "contatoId",
        v.usuario_atribuido_id::text AS "responsavelId",
        v.lead_id::text AS "leadId",
        c.lead_id::text AS "contatoLeadId"
      FROM
        modulo_atendimento.conversas v
        JOIN modulo_atendimento.contatos_canal c ON c.tenant_id = v.tenant_id
        AND c.id = v.contato_id
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.id = ${conversaId}::uuid
    `.then((linhas) => {
      const linha = linhas[PRIMEIRA_LINHA];

      if (!linha) {
        return null;
      }

      return {
        id: linha.id,
        contatoId: linha.contatoId,
        responsavelId: linha.responsavelId ?? null,
        leadId: linha.leadId ?? null,
        contatoLeadId: linha.contatoLeadId ?? null,
      };
    }),
  );
}

/**
 * Liga a pessoa ao contato e à conversa só onde ainda não há pessoa (`lead_id IS NULL`), na mesma
 * transação. Um vínculo que já existe nunca é trocado aqui.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, contatoId: string, pessoaId: string }} vinculo
 * @returns {Promise<void>}
 */
export function gravarVinculo(tenantId, { conversaId, contatoId, pessoaId }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      UPDATE modulo_atendimento.contatos_canal
      SET
        lead_id = ${pessoaId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${contatoId}::uuid
        AND lead_id IS NULL
    `;

    await tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        lead_id = ${pessoaId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
        AND lead_id IS NULL
    `;
  });
}
