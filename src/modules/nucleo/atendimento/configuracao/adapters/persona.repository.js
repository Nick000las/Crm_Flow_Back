/**
 * @file ADAPTER: tom e nome do assistente (`modulo_atendimento.persona`, migration 0098).
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * REPOSITORY: tudo passa por `getTenantClient` (RLS) e filtra `tenant_id`. Sem linha, quem
 * lê recebe `null` e aplica o padrão do C11.
 *
 * @typedef {{ nomeAssistente: string, tom: string }} PersonaGravada
 */

/**
 * @param {string} tenantId
 * @returns {Promise<PersonaGravada | null>}
 */
export function lerPersona(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        nome_assistente AS "nomeAssistente",
        tom
      FROM
        modulo_atendimento.persona
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    return /** @type {PersonaGravada[]} */ (linhas)[0] ?? null;
  });
}

/**
 * Grava nome e tom (upsert). Quem grava é o próprio tenant, com o usuário como autor.
 *
 * @param {string} tenantId
 * @param {{ nomeAssistente: string, tom: string, usuarioId: string }} dados
 */
export function gravarPersona(tenantId, { nomeAssistente, tom, usuarioId }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.persona (tenant_id, nome_assistente, tom, atualizado_em, atualizado_por)
        VALUES
          (${tenantId}::uuid, ${nomeAssistente}, ${tom}, CURRENT_TIMESTAMP, ${usuarioId}::uuid)
        ON CONFLICT (tenant_id) DO UPDATE
        SET
          nome_assistente = EXCLUDED.nome_assistente,
          tom = EXCLUDED.tom,
          atualizado_em = EXCLUDED.atualizado_em,
          atualizado_por = EXCLUDED.atualizado_por
      `,
  );
}
