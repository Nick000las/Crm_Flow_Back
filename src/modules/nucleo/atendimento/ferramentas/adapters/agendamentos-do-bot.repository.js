/**
 * @file ADAPTER: `modulo_atendimento.agendamentos_do_bot` (migration 0153, S2-B05): o vínculo
 * entre a reserva que o bot fez na agenda (C14) e a conversa, a rodada e a chamada de ferramenta
 * em que ela nasceu. Append-only. Toda query passa por `getTenantClient` (RLS) e filtra
 * `tenant_id`; a conversa e a rodada vêm da chamada gravada pelo motor, nunca do modelo.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {{ reservaId: string, chamadaId: string, rodadaId: string | null, criadoEm: Date }}
 *   AgendamentoDoBot
 */

/**
 * Grava o vínculo da reserva com a conversa da chamada. A mesma reserva de novo (chamada repetida):
 * nada muda. Chamada de outra conversa ou de outro tenant: nada é gravado (`false`).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, chamadaId: string, reservaId: string }} vinculo
 * @returns {Promise<boolean>}  `true` se gravou agora
 */
export function vincularAgendamento(tenantId, { conversaId, chamadaId, reservaId }) {
  return getTenantClient(tenantId, async (tx) => {
    const inseridas = await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.agendamentos_do_bot (tenant_id, conversa_id, rodada_id, chamada_id, reserva_id)
      SELECT
        c.tenant_id,
        c.conversa_id,
        c.rodada_id,
        c.id,
        ${reservaId}::uuid
      FROM
        modulo_atendimento.ferramentas_chamadas c
      WHERE
        c.tenant_id = ${tenantId}::uuid
        AND c.id = ${chamadaId}::uuid
        AND c.conversa_id = ${conversaId}::uuid
      ON CONFLICT (tenant_id, reserva_id) DO NOTHING
    `;

    return inseridas > 0;
  });
}

/**
 * As reservas que o bot fez nesta conversa, da mais recente para a mais antiga.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, limite: number }} filtro
 * @returns {Promise<AgendamentoDoBot[]>}
 */
export function listarAgendamentosDaConversa(tenantId, { conversaId, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        a.reserva_id::text AS "reservaId",
        a.chamada_id::text AS "chamadaId",
        a.rodada_id::text AS "rodadaId",
        a.created_at AS "criadoEm"
      FROM
        modulo_atendimento.agendamentos_do_bot a
      WHERE
        a.tenant_id = ${tenantId}::uuid
        AND a.conversa_id = ${conversaId}::uuid
      ORDER BY
        a.created_at DESC,
        a.id DESC
      LIMIT
        ${limite}
    `,
  );
}

/**
 * A rodada de uma chamada da conversa (`null` se a chamada não é desta conversa ou não tem rodada).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, chamadaId: string }} filtro
 * @returns {Promise<string | null>}
 */
export async function rodadaDaChamada(tenantId, { conversaId, chamadaId }) {
  const linhas = /** @type {{ rodadaId: string | null }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          c.rodada_id::text AS "rodadaId"
        FROM
          modulo_atendimento.ferramentas_chamadas c
        WHERE
          c.tenant_id = ${tenantId}::uuid
          AND c.id = ${chamadaId}::uuid
          AND c.conversa_id = ${conversaId}::uuid
      `,
    )
  );

  return linhas.length > 0 ? linhas[0].rodadaId : null;
}
