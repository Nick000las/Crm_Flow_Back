/**
 * @file ADAPTER: leituras da agenda para os lembretes (S2-B06, C14 v1.3) e o carimbo "o cliente
 * confirmou a presença" (migration 0170). A varredura do worker lê reservas confirmadas que
 * começam numa janela curta, pelo índice parcial `idx_agenda_reserva_confirmada_por_inicio`.
 */
import { Prisma } from '@prisma/client';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { ESTADOS_DA_RESERVA } from '../constants.js';

const FIRST_RESULT_INDEX = 0;

/**
 * @typedef {object} ReservaParaLembrar
 * @property {string} id
 * @property {string | null} pessoa_id
 * @property {string | null} servico_id
 * @property {string | null} servico_nome
 * @property {string} recurso_nome
 * @property {string | null} endereco  da unidade da reserva
 * @property {string | null} link_do_mapa
 * @property {string | null} instrucoes_preparo
 * @property {string | null} profissional_usuario_id
 * @property {Date} inicio
 * @property {Date} fim
 * @property {string} estado
 * @property {Date | null} confirmada_pelo_cliente_em
 * @property {Date} created_at
 */

const COLUNAS = Prisma.sql`
  r.id::text, r.pessoa_id::text, r.servico_id::text, srv.nome AS servico_nome,
  rec.nome AS recurso_nome, uni.endereco, uni.link_do_mapa, srv.instrucoes_preparo,
  rec.usuario_id::text AS profissional_usuario_id, r.inicio, r.fim, r.estado, r.confirmada_pelo_cliente_em, r.created_at
`;

const FONTE = Prisma.sql`
  modulo_agenda.reserva r
  JOIN modulo_agenda.recurso rec ON rec.tenant_id = r.tenant_id AND rec.id = r.recurso_id
  LEFT JOIN modulo_agenda.recurso uni ON uni.tenant_id = r.tenant_id
    AND uni.id = CASE WHEN rec.tipo = 'unidade' THEN rec.id ELSE rec.unidade_id END
  LEFT JOIN modulo_agenda.servico srv ON srv.tenant_id = r.tenant_id AND srv.id = r.servico_id
`;

/**
 * Tenants (todos, cliente administrativo, sem usuário: é job) com reserva confirmada que começa
 * entre `de` e `ate`. Só ids.
 *
 * @param {{ de: Date, ate: Date }} janela
 * @returns {Promise<string[]>}
 */
export async function tenantsComReservaNaJanela({ de, ate }) {
  const linhas = await getAdminClient().$queryRaw`
    SELECT DISTINCT
      tenant_id::text
    FROM
      modulo_agenda.reserva
    WHERE
      estado = ${ESTADOS_DA_RESERVA.CONFIRMADA}
      AND inicio > ${de}::timestamptz
      AND inicio <= ${ate}::timestamptz
  `;

  return linhas.map((linha) => linha.tenant_id);
}

/**
 * Reservas confirmadas do tenant que começam entre `de` (exclusivo) e `ate`, com os nomes.
 *
 * @param {string} tenantId
 * @param {{ de: Date, ate: Date, limite: number }} filtro
 * @returns {Promise<ReservaParaLembrar[]>}
 */
export function listarConfirmadasNaJanela(tenantId, { de, ate, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.estado = ${ESTADOS_DA_RESERVA.CONFIRMADA}
        AND r.inicio > ${de}::timestamptz
        AND r.inicio <= ${ate}::timestamptz
      ORDER BY
        r.inicio,
        r.id
      LIMIT
        ${limite}
    `,
  );
}

/**
 * Reservas pelos ids, com os nomes (qualquer estado).
 *
 * @param {string} tenantId
 * @param {string[]} ids
 * @returns {Promise<ReservaParaLembrar[]>}
 */
export function buscarReservasComNomes(tenantId, ids) {
  if (ids.length === 0) {
    return Promise.resolve([]);
  }

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.id = ANY (${ids}::UUID[])
    `,
  );
}

/**
 * Reservas confirmadas da pessoa que ainda não terminaram, da mais próxima para a mais distante.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, de: Date, limite: number }} filtro
 * @returns {Promise<ReservaParaLembrar[]>}
 */
export function listarConfirmadasDaPessoa(tenantId, { pessoaId, de, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.pessoa_id = ${pessoaId}::uuid
        AND r.estado = ${ESTADOS_DA_RESERVA.CONFIRMADA}
        AND r.fim > ${de}::timestamptz
      ORDER BY
        r.inicio,
        r.id
      LIMIT
        ${limite}
    `,
  );
}

/**
 * Grava o carimbo da confirmação do cliente, só na reserva confirmada.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {Date} agora
 */
export function carimbarConfirmacaoDoCliente(tx, tenantId, reservaId, agora) {
  return tx.$queryRaw`
    UPDATE modulo_agenda.reserva
    SET
      confirmada_pelo_cliente_em = ${agora}::timestamptz,
      updated_at = CURRENT_TIMESTAMP
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${reservaId}::uuid
      AND estado = ${ESTADOS_DA_RESERVA.CONFIRMADA}
    RETURNING
      id::text,
      recurso_id::text,
      servico_id::text,
      pessoa_id::text,
      inicio,
      fim,
      ocupado_ate,
      estado,
      expira_em,
      origem,
      chave_idempotencia,
      criado_por_id::text,
      confirmada_em,
      confirmada_pelo_cliente_em,
      cancelada_em,
      cancelada_por_id::text,
      motivo_cancelamento,
      created_at,
      updated_at
  `.then((linhas) => linhas[FIRST_RESULT_INDEX]);
}
