/**
 * @file ADAPTER: leitura da tela da agenda (S2-B03): reservas por período e recurso (com o nome
 * do recurso e do serviço), recursos do quadro, expediente e bloqueios de vários recursos de uma
 * vez. Só leitura; a escrita continua no C14. Toda query passa por `getTenantClient` (RLS) e
 * ainda filtra `tenant_id`.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {import('./agenda-reservas.repository.js').ReservaRow & {
 *   recurso_nome: string, servico_nome: string | null,
 * }} ReservaDoPeriodo
 */

/** Colunas de `ReservaDoPeriodo`. Texto fixo deste arquivo: único motivo pra `Prisma.raw`. */
const COLUNAS = Prisma.raw(`
  r.id::text, r.recurso_id::text, r.servico_id::text, r.pessoa_id::text, r.inicio, r.fim,
  r.ocupado_ate, r.estado, r.expira_em, r.origem, r.chave_idempotencia, r.criado_por_id::text,
  r.confirmada_em, r.cancelada_em, r.cancelada_por_id::text, r.motivo_cancelamento, r.created_at,
  r.updated_at, rec.nome AS recurso_nome, srv.nome AS servico_nome
`);

/**
 * As reservas que tocam o período `[de, ate)`, de todos os estados (a tela mostra as canceladas
 * esmaecidas), de um recurso ou de todos. Ordem estável: início, recurso e id. Lê `limite + 1`
 * linhas para o service saber se cortou.
 *
 * @param {string} tenantId
 * @param {{ de: Date, ate: Date, recursoId: string | null, limite: number }} filtro
 * @returns {Promise<ReservaDoPeriodo[]>}
 */
export function listarReservasDoPeriodo(tenantId, { de, ate, recursoId, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_agenda.reserva r
        JOIN modulo_agenda.recurso rec ON rec.tenant_id = r.tenant_id
        AND rec.id = r.recurso_id
        LEFT JOIN modulo_agenda.servico srv ON srv.tenant_id = r.tenant_id
        AND srv.id = r.servico_id
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.fim > ${de}::timestamptz
        AND r.inicio < ${ate}::timestamptz
        AND (
          ${recursoId}::uuid IS NULL
          OR r.recurso_id = ${recursoId}::uuid
        )
      ORDER BY
        r.inicio,
        r.recurso_id,
        r.id
      LIMIT
        ${limite + 1}
    `,
  );
}

/**
 * Os recursos ativos (ou o recurso pedido, mesmo inativo, para a tela não quebrar num atalho
 * antigo), por tipo e nome.
 *
 * @param {string} tenantId
 * @param {string | null} recursoId
 * @returns {Promise<import('./agenda-recursos.repository.js').RecursoRow[]>}
 */
export function listarRecursosDoQuadro(tenantId, recursoId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        tipo,
        nome,
        descricao,
        usuario_id::text,
        unidade_id::text,
        ativo,
        created_at,
        updated_at
      FROM
        modulo_agenda.recurso
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          (
            ${recursoId}::uuid IS NULL
            AND ativo
          )
          OR id = ${recursoId}::uuid
        )
      ORDER BY
        tipo,
        nome,
        id
    `,
  );
}

/**
 * O expediente semanal de vários recursos.
 *
 * @param {string} tenantId
 * @param {string[]} recursoIds
 * @returns {Promise<{ recurso_id: string, dia_semana: number, inicio_minutos: number,
 *   fim_minutos: number }[]>}
 */
export function listarExpedienteDosRecursos(tenantId, recursoIds) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        recurso_id::text,
        dia_semana,
        inicio_minutos,
        fim_minutos
      FROM
        modulo_agenda.expediente
      WHERE
        tenant_id = ${tenantId}::uuid
        AND recurso_id = ANY (${recursoIds}::UUID[])
      ORDER BY
        recurso_id,
        dia_semana,
        inicio_minutos
    `,
  );
}

/**
 * Os bloqueios que tocam `[de, ate)` e valem para algum dos recursos: do próprio recurso, da
 * unidade dele (`recursoIds` já traz as unidades) ou da empresa inteira (`recurso_id` nulo).
 *
 * @param {string} tenantId
 * @param {string[]} recursoIds
 * @param {{ de: Date, ate: Date }} janela
 * @returns {Promise<{ id: string, recurso_id: string | null, tipo: string, motivo: string | null,
 *   inicio: Date, fim: Date }[]>}
 */
export function listarBloqueiosDoPeriodo(tenantId, recursoIds, { de, ate }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        recurso_id::text,
        tipo,
        motivo,
        inicio,
        fim
      FROM
        modulo_agenda.bloqueio
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          recurso_id IS NULL
          OR recurso_id = ANY (${recursoIds}::UUID[])
        )
        AND fim > ${de}::timestamptz
        AND inicio < ${ate}::timestamptz
      ORDER BY
        inicio,
        id
    `,
  );
}
