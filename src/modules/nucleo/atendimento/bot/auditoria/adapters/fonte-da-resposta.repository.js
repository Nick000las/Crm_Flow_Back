/**
 * @file ADAPTER: leitura da fonte de uma resposta do bot (S2-C04): a rodada que enviou a mensagem
 * (`rodadas_bot.resposta_mensagem_id`) e, dos trechos que ela usou, o título do documento, a página
 * e o começo do texto (já cortado no SQL). Tudo por `getTenantClient` (RLS) e com `tenant_id`.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { LIMITES_DA_AUDITORIA } from '../constants.js';

/**
 * A rodada cuja resposta é esta mensagem, na conversa. Mensagem que não saiu do bot: `null`.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string }} alvo
 * @returns {Promise<{ rodadaId: string, criadaEm: Date, mensagemId: string, fontes: object | null } | null>}
 */
export function buscarRodadaDaMensagemDoBot(tenantId, { conversaId, mensagemId }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ rodadaId: string, criadaEm: Date, mensagemId: string,
      fontes: object | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          rb.id::text AS "rodadaId",
          rb.created_at AS "criadaEm",
          rb.resposta_mensagem_id::text AS "mensagemId",
          rb.fontes
        FROM
          modulo_atendimento.rodadas_bot rb
        WHERE
          rb.tenant_id = ${tenantId}::uuid
          AND rb.conversa_id = ${conversaId}::uuid
          AND rb.resposta_mensagem_id = ${mensagemId}::uuid
        LIMIT
          1
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Os trechos pedidos que a base ainda tem, com o título do documento e o começo do texto (até o
 * limite da fonte; o resto do texto nunca sai do banco).
 *
 * @param {string} tenantId
 * @param {string[]} trechoIds
 */
export function buscarTrechosDaFonte(tenantId, trechoIds) {
  if (trechoIds.length === 0) {
    return Promise.resolve([]);
  }

  const ids = Prisma.join(trechoIds.map((id) => Prisma.sql`${id}::uuid`));

  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {{ trechoId: string, documentoId: string, documento: string, pagina: number | null,
        texto: string }[]} */ (
        await tx.$queryRaw`
          SELECT
            t.id::text AS "trechoId",
            t.documento_id::text AS "documentoId",
            d.nome AS documento,
            t.pagina,
            left(t.texto, ${LIMITES_DA_AUDITORIA.TRECHO_DA_FONTE}::int) AS texto
          FROM
            modulo_atendimento.trechos_conhecimento t
            JOIN modulo_atendimento.documentos_conhecimento d ON d.tenant_id = t.tenant_id
            AND d.id = t.documento_id
          WHERE
            t.tenant_id = ${tenantId}::uuid
            AND t.id IN (${ids})
        `
      ),
  );
}
