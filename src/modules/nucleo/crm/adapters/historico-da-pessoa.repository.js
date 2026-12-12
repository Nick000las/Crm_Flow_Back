/**
 * @file ADAPTER: leitura por keyset do histórico de UMA pessoa no CRM (E04): atividades, orçamentos
 * (dos negócios dela, sem os funis ocultos ao papel) e formulários respondidos. Só o que o histórico
 * mostra (ids, tipo, título curto, situação, número e instante): nunca as respostas do formulário,
 * as notas da atividade nem os valores do orçamento. Toda query passa por `getTenantClient` (RLS) e
 * filtra `tenant_id`.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * O instante de cada linha como texto UTC com microssegundos (`...Z`): a ordem do cursor é a do
 * banco, sem perda no JavaScript. Colunas `TIMESTAMP` (sem fuso) são tratadas como UTC.
 *
 * @param {Prisma.Sql} ts  expressão `timestamptz` já pronta
 */
const instanteDoBanco = (ts) =>
  Prisma.sql`to_char(${ts} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z'`;

/**
 * Keyset: depois do cursor, na ordem (instante desc, id desc).
 *
 * @param {Prisma.Sql} ts
 * @param {Prisma.Sql} id
 * @param {{ instante: string, id: string } | null} cursor
 */
const depoisDoCursor = (ts, id, cursor) =>
  cursor
    ? Prisma.sql`AND (${ts}, ${id}) < (${cursor.instante}::timestamptz, ${cursor.id}::uuid)`
    : Prisma.empty;

/** Só os negócios em funis que o papel vê (`ocultos`: ids dos funis ocultos ao papel). */
const semFunisOcultos = (ocultos) =>
  ocultos.length === 0
    ? Prisma.empty
    : Prisma.sql`AND d.pipeline_id NOT IN (${Prisma.join(ocultos.map((id) => Prisma.sql`${id}::uuid`))})`;

/**
 * @typedef {{ instante: string, id: string }} PosicaoDoHistorico
 * @typedef {{ tenantId: string, pessoaId: string, quantos: number,
 *   cursor: PosicaoDoHistorico | null }} Pagina
 */

/**
 * Atividades registradas na pessoa (`crm_activity`), da mais nova para a mais antiga.
 *
 * @param {Pagina} pagina
 */
export function listarAtividadesDaPessoaParaHistorico({ tenantId, pessoaId, quantos, cursor }) {
  const ts = Prisma.sql`(a.created_at AT TIME ZONE 'UTC')`;
  const id = Prisma.sql`a.id`;

  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {{ id: string, tipo: string, titulo: string, instante: string }[]} */ (
        await tx.$queryRaw`
          SELECT
            a.id::text AS id,
            a.tipo,
            a.titulo,
            ${instanteDoBanco(ts)} AS instante
          FROM
            modulo_crm.crm_activity a
          WHERE
            a.tenant_id = ${tenantId}::uuid
            AND a.lead_id = ${pessoaId}::uuid ${depoisDoCursor(ts, id, cursor)}
          ORDER BY
            ${ts} DESC,
            a.id DESC
          LIMIT
            ${quantos}::int
        `
      ),
  );
}

/**
 * Orçamentos dos negócios da pessoa, sem os funis ocultos ao papel.
 *
 * @param {Pagina & { ocultos: string[] }} pagina
 */
export function listarOrcamentosDaPessoaParaHistorico({
  tenantId,
  pessoaId,
  quantos,
  cursor,
  ocultos,
}) {
  const ts = Prisma.sql`o.created_at`;
  const id = Prisma.sql`o.id`;

  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {{ id: string, numero: number, situacao: string, instante: string }[]} */ (
        await tx.$queryRaw`
          SELECT
            o.id::text AS id,
            o.numero,
            o.situacao,
            ${instanteDoBanco(ts)} AS instante
          FROM
            modulo_crm.crm_orcamento o
            JOIN modulo_crm.crm_deal d ON d.tenant_id = o.tenant_id
            AND d.id = o.deal_id
          WHERE
            o.tenant_id = ${tenantId}::uuid
            AND d.lead_id = ${pessoaId}::uuid
            AND d.deleted_at IS NULL ${semFunisOcultos(ocultos)} ${depoisDoCursor(ts, id, cursor)}
          ORDER BY
            ${ts} DESC,
            o.id DESC
          LIMIT
            ${quantos}::int
        `
      ),
  );
}

/**
 * Formulários que a pessoa respondeu (`crm_form_submission`): só o nome do formulário e o instante.
 *
 * @param {Pagina} pagina
 */
export function listarFormulariosDaPessoaParaHistorico({ tenantId, pessoaId, quantos, cursor }) {
  const ts = Prisma.sql`(s.submitted_at AT TIME ZONE 'UTC')`;
  const id = Prisma.sql`s.id`;

  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {{ id: string, formNome: string, instante: string }[]} */ (
        await tx.$queryRaw`
          SELECT
            s.id::text AS id,
            f.name AS "formNome",
            ${instanteDoBanco(ts)} AS instante
          FROM
            modulo_crm.crm_form_submission s
            JOIN modulo_crm.crm_form f ON f.tenant_id = s.tenant_id
            AND f.id = s.form_id
          WHERE
            s.tenant_id = ${tenantId}::uuid
            AND s.lead_id = ${pessoaId}::uuid ${depoisDoCursor(ts, id, cursor)}
          ORDER BY
            ${ts} DESC,
            s.id DESC
          LIMIT
            ${quantos}::int
        `
      ),
  );
}
