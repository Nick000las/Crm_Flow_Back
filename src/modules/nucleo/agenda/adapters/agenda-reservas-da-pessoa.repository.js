/**
 * @file ADAPTER: leitura das reservas de UMA pessoa com o nome do recurso e do serviço (S2-B08,
 * ficha da pessoa e painel da conversa). Só leitura sobre `modulo_agenda.reserva` (migration
 * 0143, índice `idx_agenda_reserva_pessoa`); a escrita continua no C14. Toda query passa por
 * `getTenantClient` (RLS) e ainda filtra `tenant_id`.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { ESTADOS_DA_RESERVA } from '../constants.js';

const FIRST_RESULT_INDEX = 0;

/**
 * @typedef {import('./agenda-reservas.repository.js').ReservaRow & {
 *   recurso_nome: string, servico_nome: string | null,
 * }} ReservaComNomes
 */

/** Colunas de `ReservaComNomes`. Texto fixo deste arquivo: único motivo pra `Prisma.raw`. */
const COLUNAS = Prisma.raw(`
  r.id::text, r.recurso_id::text, r.servico_id::text, r.pessoa_id::text,
  r.oportunidade_id::text, r.inicio, r.fim, r.ocupado_ate, r.estado, r.expira_em, r.origem, r.chave_idempotencia, r.criado_por_id::text,
  r.confirmada_em, r.cancelada_em, r.cancelada_por_id::text, r.motivo_cancelamento, r.created_at,
  r.updated_at, rec.nome AS recurso_nome, srv.nome AS servico_nome
`);

/** FROM com os dois nomes; o serviço pode ter sido excluído (vínculo zerado). */
const FONTE = Prisma.sql`
  modulo_agenda.reserva r
  JOIN modulo_agenda.recurso rec ON rec.tenant_id = r.tenant_id
  AND rec.id = r.recurso_id
  LEFT JOIN modulo_agenda.servico srv ON srv.tenant_id = r.tenant_id
  AND srv.id = r.servico_id
`;

/** Confirmada ou pendente não vencida que ainda não terminou. */
const ehProxima = (agora) => Prisma.sql`
  r.fim > ${agora}::timestamptz
  AND (
    r.estado = ${ESTADOS_DA_RESERVA.CONFIRMADA}
    OR (
      r.estado = ${ESTADOS_DA_RESERVA.PENDENTE}
      AND r.expira_em > ${agora}::timestamptz
    )
  )
`;

const daPessoa = (pessoaId) => Prisma.sql`r.pessoa_id = ${pessoaId}::uuid`;
const daOportunidade = (oportunidadeId) => Prisma.sql`r.oportunidade_id = ${oportunidadeId}::uuid`;

/**
 * @param {string} tenantId
 * @param {Prisma.Sql} dono
 * @param {{ agora: Date, limite: number }} filtro
 * @returns {Promise<ReservaComNomes[]>}
 */
function listarProximas(tenantId, dono, { agora, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND ${dono}
        AND ${ehProxima(agora)}
      ORDER BY
        r.inicio,
        r.id
      LIMIT
        ${limite}
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {Prisma.Sql} dono
 * @param {{ agora: Date, limite: number }} filtro
 * @returns {Promise<ReservaComNomes[]>}
 */
function listarPassadas(tenantId, dono, { agora, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND ${dono}
        AND NOT (${ehProxima(agora)})
      ORDER BY
        r.inicio DESC,
        r.id DESC
      LIMIT
        ${limite}
    `,
  );
}

/**
 * Os agendamentos que ainda vão acontecer: confirmados e pendentes não vencidos, cujo fim é
 * depois de `agora`. O mais próximo primeiro.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {{ agora: Date, limite: number }} filtro
 */
export function listarProximasDaPessoa(tenantId, pessoaId, filtro) {
  return listarProximas(tenantId, daPessoa(pessoaId), filtro);
}

/**
 * O histórico: tudo o que NÃO é "próximo" (já passou, foi cancelado ou a pendente venceu). O
 * mais recente primeiro.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {{ agora: Date, limite: number }} filtro
 */
export function listarPassadasDaPessoa(tenantId, pessoaId, filtro) {
  return listarPassadas(tenantId, daPessoa(pessoaId), filtro);
}

/**
 * S3-A02: as próximas reservas vinculadas ao negócio.
 *
 * @param {string} tenantId
 * @param {string} oportunidadeId
 * @param {{ agora: Date, limite: number }} filtro
 */
export function listarProximasDaOportunidade(tenantId, oportunidadeId, filtro) {
  return listarProximas(tenantId, daOportunidade(oportunidadeId), filtro);
}

/**
 * S3-A02: o histórico das reservas vinculadas ao negócio.
 *
 * @param {string} tenantId
 * @param {string} oportunidadeId
 * @param {{ agora: Date, limite: number }} filtro
 */
export function listarPassadasDaOportunidade(tenantId, oportunidadeId, filtro) {
  return listarPassadas(tenantId, daOportunidade(oportunidadeId), filtro);
}

/**
 * Uma reserva com os nomes; `undefined` se não existe neste tenant.
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @returns {Promise<ReservaComNomes | undefined>}
 */
export function buscarReservaComNomes(tenantId, reservaId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.id = ${reservaId}::uuid
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

/**
 * E04: as reservas da pessoa para a linha do tempo, por keyset `(início desc, id desc)`. Só o que a
 * linha mostra: id, estado, nome do serviço e o início (texto UTC com microssegundos, `...Z`).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {{ quantos: number, cursor: { instante: string, id: string } | null }} pagina
 * @returns {Promise<{ id: string, estado: string, servicoNome: string | null, instante: string }[]>}
 */
export function listarReservasDaPessoaParaHistorico(tenantId, pessoaId, { quantos, cursor }) {
  const depoisDoCursor = cursor
    ? Prisma.sql`AND (r.inicio, r.id) < (${cursor.instante}::timestamptz, ${cursor.id}::uuid)`
    : Prisma.empty;

  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {{ id: string, estado: string, servicoNome: string | null, instante: string }[]} */ (
        await tx.$queryRaw`
          SELECT
            r.id::text AS id,
            r.estado,
            srv.nome AS "servicoNome",
            to_char(r.inicio AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS instante
          FROM
            ${FONTE}
          WHERE
            r.tenant_id = ${tenantId}::uuid
            AND r.pessoa_id = ${pessoaId}::uuid ${depoisDoCursor}
          ORDER BY
            r.inicio DESC,
            r.id DESC
          LIMIT
            ${quantos}::int
        `
      ),
  );
}
