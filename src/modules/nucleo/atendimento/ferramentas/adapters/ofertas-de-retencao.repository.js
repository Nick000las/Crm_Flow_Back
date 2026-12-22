/**
 * @file ADAPTER: `modulo_atendimento.ofertas_de_retencao` (migration 0220, S3-F05): em qual
 * conversa e para qual reserva o bot já ofereceu remarcar no lugar de cancelar. Append-only, uma
 * por conversa e reserva. Toda query passa por `getTenantClient` (RLS) e filtra `tenant_id`.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {{ conversaId: string, reservaId: string }} AlvoDaOferta
 * @typedef {{ reservaId: string, rodadaId: string | null }} OfertaDeRetencao
 */

/**
 * Grava a oferta, se ainda não há uma da conversa para a reserva, e devolve a que vale.
 *
 * @param {string} tenantId
 * @param {AlvoDaOferta & { rodadaId: string | null }} oferta
 * @returns {Promise<{ nova: boolean, rodadaId: string | null }>}  `rodadaId`: a rodada da oferta
 *   que vale (a de antes, se `nova` é `false`)
 */
export function registrarOferta(tenantId, { conversaId, reservaId, rodadaId }) {
  return getTenantClient(tenantId, async (tx) => {
    const inseridas = await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.ofertas_de_retencao (tenant_id, conversa_id, reserva_id, rodada_id)
      VALUES
        (${tenantId}::uuid, ${conversaId}::uuid, ${reservaId}::uuid, ${rodadaId}::uuid)
      ON CONFLICT (tenant_id, conversa_id, reserva_id) DO NOTHING
    `;

    if (inseridas > 0) {
      return { nova: true, rodadaId };
    }

    const linhas = /** @type {{ rodadaId: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          rodada_id::text AS "rodadaId"
        FROM
          modulo_atendimento.ofertas_de_retencao
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND reserva_id = ${reservaId}::uuid
      `
    );

    return { nova: false, rodadaId: linhas[0]?.rodadaId ?? null };
  });
}

/**
 * As ofertas da conversa para as reservas dadas. Sem reserva: nenhuma, sem consultar o banco.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, reservaIds: string[] }} filtro
 * @returns {Promise<OfertaDeRetencao[]>}
 */
export async function listarOfertas(tenantId, { conversaId, reservaIds }) {
  if (reservaIds.length === 0) {
    return [];
  }

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        reserva_id::text AS "reservaId",
        rodada_id::text AS "rodadaId"
      FROM
        modulo_atendimento.ofertas_de_retencao
      WHERE
        tenant_id = ${tenantId}::uuid
        AND conversa_id = ${conversaId}::uuid
        AND reserva_id = ANY (${reservaIds}::UUID[])
    `,
  );
}
