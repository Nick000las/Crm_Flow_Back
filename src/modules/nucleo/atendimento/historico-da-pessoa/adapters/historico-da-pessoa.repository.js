/**
 * @file ADAPTER: as conversas e os transbordos de UMA pessoa para a linha do tempo (E04), por keyset
 * `(instante desc, id desc)`. Quem vê a conversa (EQP-06, `visibilidade.js`) decide o que sai: a
 * gestão vê tudo; o operador, as suas e as sem dono. Só o que a linha mostra: id, canal, instante.
 * Nada de mensagem, nota ou motivo de transbordo. Toda query passa por `getTenantClient` (RLS).
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {{ tenantId: string, pessoaId: string, quantos: number,
 *   cursor: { instante: string, id: string } | null,
 *   leitor: { todas: boolean, usuarioId: string } }} Pagina
 */

/** O instante como texto UTC com microssegundos (`...Z`), como as outras fontes do histórico. */
const instanteDoBanco = (ts) =>
  Prisma.sql`to_char(${ts} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z'`;

/** @param {{ todas: boolean, usuarioId: string }} leitor */
const recorteDaConversa = (leitor) =>
  leitor.todas
    ? Prisma.empty
    : Prisma.sql`AND (c.usuario_atribuido_id IS NULL OR c.usuario_atribuido_id = ${leitor.usuarioId}::uuid)`;

/**
 * @param {Prisma.Sql} ts
 * @param {Prisma.Sql} id
 * @param {{ instante: string, id: string } | null} cursor
 */
const depoisDoCursor = (ts, id, cursor) =>
  cursor
    ? Prisma.sql`AND (${ts}, ${id}) < (${cursor.instante}::timestamptz, ${cursor.id}::uuid)`
    : Prisma.empty;

/**
 * Conversas da pessoa que o leitor vê. `created_at` de `conversas` é `TIMESTAMP` (UTC).
 *
 * @param {Pagina} pagina
 * @returns {Promise<{ id: string, canalTipo: string, instante: string }[]>}
 */
export function listarConversasDaPessoaParaHistorico({
  tenantId,
  pessoaId,
  quantos,
  cursor,
  leitor,
}) {
  const ts = Prisma.sql`(c.created_at AT TIME ZONE 'UTC')`;
  const id = Prisma.sql`c.id`;

  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {{ id: string, canalTipo: string, instante: string }[]} */ (
        await tx.$queryRaw`
          SELECT
            c.id::text AS id,
            ca.tipo AS "canalTipo",
            ${instanteDoBanco(ts)} AS instante
          FROM
            modulo_atendimento.conversas c
            JOIN modulo_atendimento.canais ca ON ca.tenant_id = c.tenant_id
            AND ca.id = c.canal_id
          WHERE
            c.tenant_id = ${tenantId}::uuid
            AND c.lead_id = ${pessoaId}::uuid ${recorteDaConversa(leitor)} ${depoisDoCursor(ts, id, cursor)}
          ORDER BY
            ${ts} DESC,
            c.id DESC
          LIMIT
            ${quantos}::int
        `
      ),
  );
}

/**
 * Transbordos de conversas da pessoa que o leitor vê (`transbordos.created_at`, com fuso).
 *
 * @param {Pagina} pagina
 * @returns {Promise<{ id: string, instante: string }[]>}
 */
export function listarTransbordosDaPessoaParaHistorico({
  tenantId,
  pessoaId,
  quantos,
  cursor,
  leitor,
}) {
  const ts = Prisma.sql`tb.created_at`;
  const id = Prisma.sql`tb.id`;

  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {{ id: string, instante: string }[]} */ (
        await tx.$queryRaw`
          SELECT
            tb.id::text AS id,
            ${instanteDoBanco(ts)} AS instante
          FROM
            modulo_atendimento.transbordos tb
            JOIN modulo_atendimento.conversas c ON c.tenant_id = tb.tenant_id
            AND c.id = tb.conversa_id
          WHERE
            tb.tenant_id = ${tenantId}::uuid
            AND c.lead_id = ${pessoaId}::uuid ${recorteDaConversa(leitor)} ${depoisDoCursor(ts, id, cursor)}
          ORDER BY
            ${ts} DESC,
            tb.id DESC
          LIMIT
            ${quantos}::int
        `
      ),
  );
}
