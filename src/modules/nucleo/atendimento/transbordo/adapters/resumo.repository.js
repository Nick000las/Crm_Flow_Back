/**
 * @file ADAPTER: leituras do resumo do transbordo (S1-D05): o estado do transbordo na conversa,
 * o último registro em `transbordos` (0082) e as mensagens anteriores a ele. Só lê.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {{ responsavelId: string | null, pessoaId: string | null, status: string,
 *   intencao: string | null, desde: Date | null, gatilho: string | null, motivo: string | null,
 *   termo: string | null, transbordoId: string | null }} ConversaDoResumo
 */

/**
 * A conversa com o transbordo em vigor; `null` se não existe no tenant.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<ConversaDoResumo | null>}
 */
export function lerConversaDoResumo(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {ConversaDoResumo[]} */ (
      await tx.$queryRaw`
        SELECT
          v.usuario_atribuido_id AS "responsavelId",
          v.lead_id AS "pessoaId",
          v.status,
          v.intencao,
          v.aguardando_humano_desde AS "desde",
          v.transbordo_gatilho AS "gatilho",
          v.transbordo_motivo AS "motivo",
          v.transbordo_termo AS "termo",
          t.id AS "transbordoId"
        FROM
          modulo_atendimento.conversas v
          LEFT JOIN LATERAL (
            SELECT
              id
            FROM
              modulo_atendimento.transbordos
            WHERE
              tenant_id = v.tenant_id
              AND conversa_id = v.id
            ORDER BY
              created_at DESC,
              id DESC
            LIMIT
              1
          ) t ON TRUE
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id = ${conversaId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * As últimas mensagens até o momento do transbordo, da mais antiga para a mais nova. O corte é
 * pelo próprio `aguardando_humano_desde`: o que veio depois não muda o resumo.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {number} quantas
 * @returns {Promise<import('../resumo.js').MensagemDoTrecho[]>}
 */
export function lerMensagensAteOTransbordo(tenantId, conversaId, quantas) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {import('../resumo.js').MensagemDoTrecho[]} */ (
      await tx.$queryRaw`
        SELECT
          m.direcao,
          m.conteudo,
          m.transcricao
        FROM
          modulo_atendimento.mensagens m
          JOIN modulo_atendimento.conversas v ON v.tenant_id = m.tenant_id
          AND v.id = m.conversa_id
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND m.conversa_id = ${conversaId}::uuid
          AND m.created_at <= v.aguardando_humano_desde
        ORDER BY
          m.created_at DESC,
          m.id DESC
        LIMIT
          ${quantas}
      `
    );

    return [...linhas].reverse();
  });
}
