/**
 * @file ADAPTER: leituras da transferência pela ferramenta `transferir_para_equipe` (S2-AJ03 b):
 * a rodada da chamada (para o transbordo apontar para ela) e a última transferência executada
 * na conversa, com o resumo do bot (o que a auditoria do C13 guardou). Só lê.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * A rodada da chamada de ferramenta; `null` sem rodada ou sem a chamada no tenant.
 *
 * @param {string} tenantId
 * @param {string} chamadaId
 * @returns {Promise<string | null>}
 */
export function lerRodadaDaChamada(tenantId, chamadaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ rodadaId: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          rodada_id::text AS "rodadaId"
        FROM
          modulo_atendimento.ferramentas_chamadas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${chamadaId}::uuid
      `
    );

    return linhas[0]?.rodadaId ?? null;
  });
}

/**
 * A última chamada da ferramenta executada na conversa durante o transbordo em vigor (desde
 * `aguardando_humano_desde`), com a entrada (resumo, motivo e etapa pedidos; nula se o titular
 * foi anonimizado) e a saída (o que aconteceu com a etapa). `null` se não houve, ou se a
 * conversa não aguarda humano.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, ferramenta: string }} filtro
 * @returns {Promise<{ chamadaId: string, entrada: Record<string, unknown> | null,
 *   saida: Record<string, unknown> | null, executadaEm: Date } | null>}
 */
export function lerTransferenciaExecutada(tenantId, { conversaId, ferramenta }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          c.id::text AS "chamadaId",
          c.entrada,
          a.saida,
          a.created_at AS "executadaEm"
        FROM
          modulo_atendimento.conversas v
          JOIN modulo_atendimento.ferramentas_chamadas c ON c.tenant_id = v.tenant_id
          AND c.conversa_id = v.id
          JOIN modulo_atendimento.ferramentas_auditoria a ON a.tenant_id = c.tenant_id
          AND a.chamada_id = c.id
          AND a.tipo = 'executada'
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id = ${conversaId}::uuid
          AND v.aguardando_humano_desde IS NOT NULL
          AND c.ferramenta = ${ferramenta}
          AND a.created_at >= v.aguardando_humano_desde
        ORDER BY
          a.created_at DESC,
          a.id DESC
        LIMIT
          1
      `
    );

    return linhas[0] ?? null;
  });
}
