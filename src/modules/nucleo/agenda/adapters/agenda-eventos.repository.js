/**
 * @file ADAPTER: outbox `modulo_agenda.agenda_event` (migration 0144, S2-B02, C1): a gravação na
 * transação de quem mudou a reserva e a leitura pelo core (`#core/eventos`), no mesmo desenho do
 * outbox do atendimento.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getAdminClient } from '#core/db/tenantClient.js';

import { ENTIDADE_DO_EVENTO_DA_AGENDA } from '../constants.js';

/**
 * A escrita é sempre dentro da transação de quem mudou a reserva: evento e mudança entram juntos
 * ou nenhum dos dois. Por isso recebe `tx`, nunca abre conexão própria. `txid` e `seq` (a
 * posição dos consumidores) vêm dos DEFAULTs da tabela. O consumo lê todos os tenants, sem
 * usuário (é job): cliente administrativo, com `tenant_id` no WHERE sempre que o assunto é um
 * tenant.
 *
 * @typedef {import('../services/eventos-da-agenda.js').EventoDaAgenda} EventoDaAgenda
 * @typedef {{
 *   id: string, tenant_id: string, tipo: string, entidade: string, entidade_id: string,
 *   payload: Record<string, unknown> | null, txid: string, seq: string, criado_em: Date,
 * }} LinhaDeEvento
 */

/**
 * Grava os eventos na transação, na ordem. Com `chave`, o mesmo evento não entra duas vezes.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {EventoDaAgenda[]} eventos
 */
export async function publicarEventosDaAgenda(tx, tenantId, eventos) {
  if (eventos.length === 0) {
    return;
  }

  const linhas = eventos.map((evento, ordem) => ({
    ordem,
    tipo: evento.tipo,
    entidade_id: evento.reservaId,
    payload: evento.payload,
    chave: evento.chave,
  }));

  await tx.$executeRaw`
    INSERT INTO
      modulo_agenda.agenda_event (tenant_id, tipo, entidade, entidade_id, payload, chave_idempotencia)
    SELECT
      ${tenantId}::uuid,
      e.tipo,
      ${ENTIDADE_DO_EVENTO_DA_AGENDA},
      e.entidade_id,
      e.payload,
      e.chave
    FROM
      jsonb_to_recordset(${JSON.stringify(linhas)}::jsonb) AS e (ordem int, tipo text, entidade_id uuid, payload jsonb, chave text)
    ORDER BY
      e.ordem
    ON CONFLICT (tenant_id, chave_idempotencia)
    WHERE
      chave_idempotencia IS NOT NULL DO NOTHING
  `;
}

/**
 * Linha → `EventoCRM` do contrato C1 (`#core/types/module.js`), com o `txid` e o `seq` que o
 * core usa como posição. `chaves` leva só os valores string do payload.
 *
 * @param {LinhaDeEvento} linha
 * @returns {import('#core/types/module.js').EventoCRM & { txid: string, seq: string }}
 */
function paraEventoC1(linha) {
  const chaves = Object.fromEntries(
    Object.entries(linha.payload ?? {}).filter(([, valor]) => typeof valor === 'string'),
  );

  return {
    id: linha.id,
    tenantId: linha.tenant_id,
    tipo: linha.tipo,
    entidade: { tipo: linha.entidade, id: linha.entidade_id },
    chaves,
    criadoEm: new Date(linha.criado_em).toISOString(),
    txid: linha.txid,
    seq: linha.seq,
  };
}

/** Colunas de `paraEventoC1`. Texto fixo deste arquivo: único motivo pra `Prisma.raw`. */
const COLUNAS_DO_EVENTO = Prisma.raw(`
  id::text, tenant_id::text, tipo, entidade, entidade_id::text, payload, txid::text, seq::text,
  criado_em
`);

/**
 * Tenants com evento de `txid` em `[desdeTxid, ateTxid)`; nulo: sem limite daquele lado.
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
      modulo_agenda.agenda_event
    WHERE
      TRUE ${desde} ${ate}
  `;

  return linhas.map((linha) => linha.tenant_id);
}

/**
 * Até `limite` eventos do tenant depois de `depois`, abaixo de `ateTxid`, na ordem do cursor:
 * `(txid, seq)`, que dentro da transação é a ordem de gravação.
 *
 * @param {{ tenantId: string, depois: { txid: string, seq: string }, ateTxid: string, limite: number }} consulta
 */
export async function lerEventos({ tenantId, depois, ateTxid, limite }) {
  const linhas = await getAdminClient().$queryRaw`
    SELECT
      ${COLUNAS_DO_EVENTO}
    FROM
      modulo_agenda.agenda_event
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

  return linhas.map(paraEventoC1);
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
      modulo_agenda.agenda_event
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ANY (${ids}::UUID[])
    ORDER BY
      txid,
      seq
  `;

  return linhas.map(paraEventoC1);
}

/**
 * Apaga do tenant o que está até `ate` (inclusive) e foi criado antes de `antesDe`, menos
 * `preservar` (os falhos ainda não reprocessados).
 *
 * @param {{ tenantId: string, ate: { txid: string, seq: string }, antesDe: Date, preservar: string[] }} consulta
 * @returns {Promise<number>}
 */
export function limparEventos({ tenantId, ate, antesDe, preservar }) {
  return getAdminClient().$executeRaw`
    DELETE FROM modulo_agenda.agenda_event
    WHERE
      tenant_id = ${tenantId}::uuid
      AND (txid, seq) <= (${ate.txid}::xid8, ${ate.seq}::bigint)
      AND criado_em < ${antesDe}::timestamptz
      AND id <> ALL (${preservar}::UUID[])
  `;
}
