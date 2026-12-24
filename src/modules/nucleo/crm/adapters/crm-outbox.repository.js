/**
 * @file ADAPTER: outbox `modulo_crm.crm_event` (migration 0037).
 */
import { Prisma } from '@prisma/client';

import { getAdminClient } from '#core/db/tenantClient.js';

import { ENTIDADE_DO_EVENTO_DA_PESSOA } from '../constants.js';
import { paraEventoCRM } from './crm-evento.read-model.js';

/**
 * ADAPTER: outbox `modulo_crm.crm_event` (migrations 0037, 0050 e 0051). A escrita é
 * sempre dentro da transação de quem mudou o dado: evento e mudança entram
 * juntos ou nenhum dos dois. Por isso recebe `tx`, nunca abre conexão própria.
 * O `txid` (posição dos consumidores) vem do DEFAULT `pg_current_xact_id()`.
 * O consumo (`#core/eventos`) lê todos os tenants, sem usuário: por isso usa o
 * cliente administrativo.
 *
 * O payload leva só ids e chaves de status, nunca dado pessoal.
 *
 * @typedef {{ tipo: string, entidade: string, entidadeId: string, payload: Record<string, unknown> }} EventoCrm
 */

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {EventoCrm} evento
 */
export function publicarEvento(tx, tenantId, { tipo, entidade, entidadeId, payload }) {
  return tx.$executeRaw`
    INSERT INTO
      modulo_crm.crm_event (tenant_id, tipo, entidade, entidade_id, payload)
    VALUES
      (${tenantId}::uuid, ${tipo}, ${entidade}, ${entidadeId}::uuid, ${JSON.stringify(payload)}::jsonb)
  `;
}

/**
 * Vários eventos num comando só, na ordem dada (é a ordem do `seq`).
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {EventoCrm[]} eventos
 */
export async function publicarEventos(tx, tenantId, eventos) {
  if (eventos.length === 0) {
    return;
  }

  const linhas = eventos.map(({ tipo, entidade, entidadeId, payload }, ordem) => ({
    ordem,
    tipo,
    entidade,
    entidade_id: entidadeId,
    payload,
  }));

  await tx.$executeRaw`
    INSERT INTO
      modulo_crm.crm_event (tenant_id, tipo, entidade, entidade_id, payload)
    SELECT
      ${tenantId}::uuid,
      e.tipo,
      e.entidade,
      e.entidade_id,
      e.payload
    FROM
      jsonb_to_recordset(${JSON.stringify(linhas)}::jsonb) AS e (ordem int, tipo text, entidade text, entidade_id uuid, payload jsonb)
    ORDER BY
      e.ordem
  `;
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} leadId
 * @param {string} tipo
 */
export function publicarEventoDaPessoa(tx, tenantId, leadId, tipo) {
  return publicarEvento(tx, tenantId, eventoDaPessoa(leadId, tipo));
}

/**
 * @param {string} leadId
 * @param {string} tipo
 * @returns {EventoCrm}
 */
export function eventoDaPessoa(leadId, tipo) {
  return { tipo, entidade: ENTIDADE_DO_EVENTO_DA_PESSOA, entidadeId: leadId, payload: {} };
}

/** Colunas de `paraEventoCRM`. Texto fixo deste arquivo: único motivo pra `Prisma.raw`. */
const COLUNAS_DO_EVENTO = Prisma.raw(`
  id::text, tenant_id::text, tipo, entidade, entidade_id::text, payload, txid::text, seq::text,
  occurred_at AT TIME ZONE current_setting('TimeZone') AS criado_em
`);

/**
 * Fonte de eventos do CRM para `#core/eventos` (`Module.fonteDeEventos`). É
 * leitura entre tenants feita por job, sem usuário: cliente administrativo,
 * com `tenant_id` no WHERE sempre que o assunto é um tenant.
 *
 * Tenants com evento de `txid` em `[desdeTxid, ateTxid)`; nulo: sem limite.
 *
 * @param {{ desdeTxid: string | null, ateTxid: string | null }} consulta
 * @returns {Promise<string[]>}
 */
export async function tenantsComEventos({ desdeTxid, ateTxid }) {
  const desde = desdeTxid === null ? Prisma.empty : Prisma.sql`AND txid >= ${desdeTxid}::xid8`;
  const ate = ateTxid === null ? Prisma.empty : Prisma.sql`AND txid < ${ateTxid}::xid8`;
  const linhas = await getAdminClient().$queryRaw`
    SELECT DISTINCT
      tenant_id::text
    FROM
      modulo_crm.crm_event
    WHERE
      TRUE ${desde} ${ate}
  `;

  return linhas.map((linha) => linha.tenant_id);
}

/**
 * Até `limite` eventos do tenant depois de `depois`, abaixo de `ateTxid`, na
 * ordem do cursor: `(txid, seq)`, que dentro da transação é a ordem de gravação.
 *
 * @param {{ tenantId: string, depois: { txid: string, seq: string }, ateTxid: string, limite: number }} consulta
 */
export async function lerEventos({ tenantId, depois, ateTxid, limite }) {
  const linhas = await getAdminClient().$queryRaw`
    SELECT
      ${COLUNAS_DO_EVENTO}
    FROM
      modulo_crm.crm_event
    WHERE
      tenant_id = ${tenantId}::uuid
      AND txid < ${ateTxid}::xid8
      AND (txid, seq) > (${depois.txid}::xid8, ${depois.seq}::bigint)
    ORDER BY
      txid,
      seq
    LIMIT
      ${limite}
  `;

  return linhas.map(paraEventoCRM);
}

/**
 * @param {{ tenantId: string, ids: string[] }} consulta
 */
export async function lerEventosPorIds({ tenantId, ids }) {
  if (ids.length === 0) {
    return [];
  }

  const linhas = await getAdminClient().$queryRaw`
    SELECT
      ${COLUNAS_DO_EVENTO}
    FROM
      modulo_crm.crm_event
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ANY (${ids}::UUID[])
    ORDER BY
      txid,
      seq
  `;

  return linhas.map(paraEventoCRM);
}

/**
 * Apaga do tenant o que está até `ate` (inclusive) e foi criado antes de
 * `antesDe`, menos `preservar`. `occurred_at` é `timestamp` sem fuso, na hora
 * da sessão: `antesDe` é convertido para a mesma referência.
 *
 * @param {{ tenantId: string, ate: { txid: string, seq: string }, antesDe: Date, preservar: string[] }} consulta
 * @returns {Promise<number>}
 */
export function limparEventos({ tenantId, ate, antesDe, preservar }) {
  return getAdminClient().$executeRaw`
    DELETE FROM modulo_crm.crm_event
    WHERE
      tenant_id = ${tenantId}::uuid
      AND (txid, seq) <= (${ate.txid}::xid8, ${ate.seq}::bigint)
      AND occurred_at < (${antesDe}::timestamptz AT TIME ZONE current_setting('TimeZone'))
      AND id <> ALL (${preservar}::UUID[])
  `;
}

/**
 * Oportunidades de cada pessoa, para o evento dela chegar aos cards.
 *
 * @param {string[]} leadIds
 * @returns {Promise<{ id: string, tenant_id: string, pipeline_id: string }[]>}
 */
export function buscarOportunidadesParaEventos(leadIds) {
  return getAdminClient().$queryRaw`
    SELECT
      id::text,
      tenant_id::text,
      pipeline_id::text
    FROM
      modulo_crm.crm_deal
    WHERE
      lead_id = ANY (${leadIds}::UUID[])
      AND deleted_at IS NULL
  `;
}
