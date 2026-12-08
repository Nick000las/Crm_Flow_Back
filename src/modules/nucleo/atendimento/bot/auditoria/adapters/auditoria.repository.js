/**
 * @file ADAPTER: consulta da auditoria das respostas do bot (S1-D09): as rodadas decididas da
 * conversa (0077, 0084) com o rascunho (0080, 0081) e quem decidiu.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {{
 *   rodadaId: string, criadaEm: Date, mensagemRecebidaId: string, estado: string,
 *   modoIa: string | null, decisao: string, motivo: string | null, entrega: string | null,
 *   resposta: string | null, respostaMensagemId: string | null, contextoVersao: string | null,
 *   modelo: string | null, custoCentavos: number | null, fontes: object | null,
 *   rascunhoId: string | null, rascunhoEstado: string | null, rascunhoMotivo: string | null,
 *   textoEditado: string | null, decididoPorId: string | null, decididoPorNome: string | null,
 *   decididoEm: Date | null, prazoVencidoEm: Date | null, clienteAvisadoEm: Date | null,
 * }} LinhaDaAuditoria
 */

/**
 * Da rodada mais nova para a mais antiga. `cursor` é o id da última rodada já lida (id de outra
 * conversa não casa e devolve vazio).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, limite: number, cursor: string | null }} filtro
 * @returns {Promise<LinhaDaAuditoria[]>}
 */
export function listarRodadasAuditadas(tenantId, { conversaId, limite, cursor }) {
  const depoisDoCursor = cursor
    ? Prisma.sql`
        AND (rb.created_at, rb.id) < (
          SELECT
            c.created_at,
            c.id
          FROM
            modulo_atendimento.rodadas_bot c
          WHERE
            c.tenant_id = ${tenantId}::uuid
            AND c.conversa_id = ${conversaId}::uuid
            AND c.id = ${cursor}::uuid
        )
      `
    : Prisma.empty;

  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {LinhaDaAuditoria[]} */ (
        await tx.$queryRaw`
          SELECT
            rb.id::text AS "rodadaId",
            rb.created_at AS "criadaEm",
            rb.mensagem_id::text AS "mensagemRecebidaId",
            rb.estado,
            rb.modo_ia AS "modoIa",
            rb.decisao,
            rb.motivo,
            rb.entrega,
            rb.resposta,
            rb.resposta_mensagem_id::text AS "respostaMensagemId",
            rb.contexto_versao AS "contextoVersao",
            rb.modelo,
            rb.custo_centavos::float8 AS "custoCentavos",
            rb.fontes,
            r.id::text AS "rascunhoId",
            r.estado AS "rascunhoEstado",
            r.motivo AS "rascunhoMotivo",
            r.texto_editado AS "textoEditado",
            r.decidido_por::text AS "decididoPorId",
            u.nome AS "decididoPorNome",
            r.decidido_em AS "decididoEm",
            r.prazo_vencido_em AS "prazoVencidoEm",
            r.cliente_avisado_em AS "clienteAvisadoEm"
          FROM
            modulo_atendimento.rodadas_bot rb
            LEFT JOIN modulo_atendimento.rascunhos_bot r ON r.tenant_id = rb.tenant_id
            AND r.rodada_id = rb.id
            LEFT JOIN public.usuarios u ON u.tenant_id = r.tenant_id
            AND u.id = r.decidido_por
          WHERE
            rb.tenant_id = ${tenantId}::uuid
            AND rb.conversa_id = ${conversaId}::uuid
            AND rb.decisao IS NOT NULL ${depoisDoCursor}
          ORDER BY
            rb.created_at DESC,
            rb.id DESC
          LIMIT
            ${limite}::int
        `
      ),
  );
}
