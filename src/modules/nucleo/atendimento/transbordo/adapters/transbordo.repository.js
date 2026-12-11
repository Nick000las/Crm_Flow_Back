/**
 * @file ADAPTER: transbordo para humano (S1-D04, migration 0082): o estado na conversa, o
 * histórico (`transbordos`) e a configuração do dono (`config_transbordo`).
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { eventoTransbordo } from '#modules/nucleo/atendimento/eventos/payloads.js';

/**
 * As listas que o dono acrescentou ao padrão; `null` sem linha.
 *
 * @param {string} tenantId
 * @returns {Promise<{ pedidoHumano: string[], palavrasDeRisco: string[],
 *   assuntosParaHumano: string[], atualizadoEm: Date } | null>}
 */
export function lerConfigDoTransbordo(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          pedido_humano AS "pedidoHumano",
          palavras_de_risco AS "palavrasDeRisco",
          assuntos_para_humano AS "assuntosParaHumano",
          atualizado_em AS "atualizadoEm"
        FROM
          modulo_atendimento.config_transbordo
        WHERE
          tenant_id = ${tenantId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Grava (ou cria) as listas do dono.
 *
 * @param {string} tenantId
 * @param {{ pedidoHumano: string[], palavrasDeRisco: string[], assuntosParaHumano: string[],
 *   usuarioId: string }} config
 * @returns {Promise<void>}
 */
export function gravarConfigDoTransbordo(tenantId, config) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.config_transbordo (
          tenant_id,
          pedido_humano,
          palavras_de_risco,
          assuntos_para_humano,
          atualizado_por
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${config.pedidoHumano}::TEXT[],
          ${config.palavrasDeRisco}::TEXT[],
          ${config.assuntosParaHumano}::TEXT[],
          ${config.usuarioId}::uuid
        )
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        pedido_humano = EXCLUDED.pedido_humano,
        palavras_de_risco = EXCLUDED.palavras_de_risco,
        assuntos_para_humano = EXCLUDED.assuntos_para_humano,
        atualizado_por = EXCLUDED.atualizado_por,
        atualizado_em = CURRENT_TIMESTAMP
    `;
  });
}

/**
 * A conversa passa a aguardar humano com o motivo, e o transbordo entra no histórico, numa
 * transação, com o `conversa.transbordo` do C1 (S2-E01). Conversa que já aguarda humano (ou
 * resolvida, ou de outro tenant) não muda: `false`, e o primeiro motivo fica.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, rodadaId: string | null, gatilho: string, motivo: string,
 *   termo: string | null }} transbordo
 * @returns {Promise<boolean>}
 */
export function marcarAguardandoHumano(tenantId, transbordo) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        aguardando_humano_desde = CURRENT_TIMESTAMP,
        transbordo_gatilho = ${transbordo.gatilho},
        transbordo_motivo = ${transbordo.motivo},
        transbordo_termo = ${transbordo.termo}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${transbordo.conversaId}::uuid
        AND aguardando_humano_desde IS NULL
        AND status <> 'resolvida'
    `;

    if (alteradas === 0) {
      return false;
    }

    const [historico] = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.transbordos (tenant_id, conversa_id, rodada_id, gatilho, motivo, termo)
        VALUES
          (${tenantId}::uuid, ${transbordo.conversaId}::uuid, ${transbordo.rodadaId}::uuid, ${transbordo.gatilho}, ${transbordo.motivo}, ${transbordo.termo})
        RETURNING
          id::text
      `
    );

    await publicarEventos(tx, tenantId, [
      eventoTransbordo({
        conversaId: transbordo.conversaId,
        transbordoId: historico.id,
        gatilho: transbordo.gatilho,
        motivo: transbordo.motivo,
        rodadaId: transbordo.rodadaId,
      }),
    ]);

    return true;
  });
}
