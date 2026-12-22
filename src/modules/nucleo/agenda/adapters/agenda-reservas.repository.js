/**
 * @file ADAPTER: `modulo_agenda.reserva` (migration 0143, S2-B02, C14). Abre a transação com a
 * trava do recurso (lock advisory transacional por tenant e recurso) e oferece as operações
 * nomeadas que o service usa dentro dela. Toda query passa por `getTenantClient` (RLS) e ainda
 * filtra `tenant_id`. A restrição de exclusão da tabela é a garantia final contra o duplo
 * agendamento; a trava serializa as reservas do mesmo recurso (limite por dia e mensagens).
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { ESTADOS_DA_RESERVA, LIMITES_DA_RESERVA, SQLSTATE } from '../constants.js';

const FIRST_RESULT_INDEX = 0;

/**
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Tx
 *
 * @typedef {object} ReservaRow
 * @property {string} id
 * @property {string} recurso_id
 * @property {string | null} servico_id
 * @property {string | null} pessoa_id
 * @property {string | null} oportunidade_id
 * @property {Date} inicio
 * @property {Date} fim
 * @property {Date} ocupado_ate
 * @property {string} estado
 * @property {Date | null} expira_em
 * @property {string} origem
 * @property {string} chave_idempotencia
 * @property {string | null} criado_por_id
 * @property {Date | null} confirmada_em
 * @property {Date | null} confirmada_pelo_cliente_em
 * @property {Date | null} cancelada_em
 * @property {string | null} cancelada_por_id
 * @property {string | null} motivo_cancelamento
 * @property {Date} created_at
 * @property {Date} updated_at
 *
 * @typedef {{ conflito: 'horario' | 'chave' }} ConflitoDeGravacao
 */

/** Colunas de `ReservaRow`. Texto fixo deste arquivo: único motivo pra `Prisma.raw`. */
const COLUNAS = Prisma.raw(`
  id::text, recurso_id::text, servico_id::text, pessoa_id::text, oportunidade_id::text, inicio,
  fim, ocupado_ate,
  estado, expira_em, origem, chave_idempotencia, criado_por_id::text, confirmada_em,
  confirmada_pelo_cliente_em, cancelada_em, cancelada_por_id::text, motivo_cancelamento, created_at, updated_at
`);

const primeiro = (rows) => rows[FIRST_RESULT_INDEX];

/** @param {unknown} erro */
function sqlstate(erro) {
  const e = /** @type {{ meta?: { code?: string }, message?: string } | null} */ (erro);
  const doMeta = e?.meta?.code;

  if (doMeta) {
    return doMeta;
  }

  return Object.values(SQLSTATE).find((codigo) => String(e?.message ?? '').includes(codigo));
}

/**
 * Traduz a violação que o service trata (a trava e a chave) num resultado; o resto sobe.
 *
 * @param {unknown} erro
 * @returns {ConflitoDeGravacao}
 */
function conflitoOuLanca(erro) {
  const codigo = sqlstate(erro);

  if (codigo === SQLSTATE.EXCLUSAO) {
    return { conflito: 'horario' };
  }

  if (codigo === SQLSTATE.UNICIDADE) {
    return { conflito: 'chave' };
  }

  throw erro;
}

/**
 * Abre a transação do tenant e pega a trava do recurso antes do callback. A trava é
 * transacional: sai no commit ou no rollback. Duas reservas do mesmo recurso esperam uma pela
 * outra; recursos diferentes não. Em READ COMMITTED, cada comando depois da trava enxerga o
 * que quem a segurava antes confirmou.
 *
 * @template T
 * @param {string} tenantId
 * @param {string} recursoId
 * @param {(tx: Tx) => Promise<T>} callback
 * @returns {Promise<T>}
 */
export function naTravaDoRecurso(tenantId, recursoId, callback) {
  const chave = `agenda.reserva:${tenantId}:${recursoId}`;

  return getTenantClient(
    tenantId,
    async (tx) => {
      await tx.$executeRaw`
        SELECT
          pg_advisory_xact_lock(hashtextextended (${chave}, 0))
      `;

      return callback(tx);
    },
    { timeout: LIMITES_DA_RESERVA.TEMPO_DA_TRANSACAO_MS },
  );
}

/**
 * Uma transação do tenant sem a trava do recurso (para mudar só o estado de uma reserva, que
 * trava a linha com `buscarReservaParaMudar`).
 *
 * @template T
 * @param {string} tenantId
 * @param {(tx: Tx) => Promise<T>} callback
 * @returns {Promise<T>}
 */
export function naTransacaoDaAgenda(tenantId, callback) {
  return getTenantClient(tenantId, callback, {
    timeout: LIMITES_DA_RESERVA.TEMPO_DA_TRANSACAO_MS,
  });
}

/**
 * @param {string} tenantId
 * @param {string} reservaId
 * @returns {Promise<ReservaRow | undefined>}
 */
export function buscarReserva(tenantId, reservaId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_agenda.reserva
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${reservaId}::uuid
    `.then(primeiro),
  );
}

/**
 * A reserva com a linha travada até o fim da transação.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} reservaId
 * @returns {Promise<ReservaRow | undefined>}
 */
export function buscarReservaParaMudar(tx, tenantId, reservaId) {
  return tx.$queryRaw`
    SELECT
      ${COLUNAS}
    FROM
      modulo_agenda.reserva
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${reservaId}::uuid
    FOR UPDATE
  `.then(primeiro);
}

/**
 * @param {Tx | null} tx  `null`: abre a própria transação
 * @param {string} tenantId
 * @param {string} chave
 * @returns {Promise<ReservaRow | undefined>}
 */
export function buscarReservaPorChave(tx, tenantId, chave) {
  const consulta = (cliente) =>
    cliente.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_agenda.reserva
      WHERE
        tenant_id = ${tenantId}::uuid
        AND chave_idempotencia = ${chave}
    `.then(primeiro);

  return tx ? consulta(tx) : getTenantClient(tenantId, consulta);
}

/**
 * As reservas que ocupam algum dos recursos no período `[de, ate)`: confirmadas e pendentes
 * ainda não vencidas em `agora`. `exceto` tira uma reserva (a que está sendo remarcada).
 *
 * @param {Tx | null} tx  `null`: abre a própria transação
 * @param {string} tenantId
 * @param {{ recursoIds: string[], de: Date, ate: Date, agora: Date, exceto?: string | null }} filtro
 * @returns {Promise<Pick<ReservaRow, 'id' | 'recurso_id' | 'inicio' | 'fim' | 'ocupado_ate'>[]>}
 */
export function listarReservasAtivas(tx, tenantId, { recursoIds, de, ate, agora, exceto = null }) {
  const consulta = (cliente) =>
    cliente.$queryRaw`
      SELECT
        id::text,
        recurso_id::text,
        inicio,
        fim,
        ocupado_ate
      FROM
        modulo_agenda.reserva
      WHERE
        tenant_id = ${tenantId}::uuid
        AND recurso_id = ANY (${recursoIds}::UUID[])
        AND (
          estado = ${ESTADOS_DA_RESERVA.CONFIRMADA}
          OR (
            estado = ${ESTADOS_DA_RESERVA.PENDENTE}
            AND expira_em > ${agora}::timestamptz
          )
        )
        AND ocupado_ate > ${de}::timestamptz
        AND inicio < ${ate}::timestamptz
        AND (
          ${exceto}::uuid IS NULL
          OR id <> ${exceto}::uuid
        )
      ORDER BY
        inicio
    `;

  return tx ? consulta(tx) : getTenantClient(tenantId, consulta);
}

/**
 * Cancela (motivo `expirada`) as pendentes vencidas em `agora`: de um recurso ou, sem ele, do
 * tenant inteiro. Devolve as que mudaram, para o evento.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ recursoId?: string | null, agora: Date, motivo: string }} filtro
 * @returns {Promise<ReservaRow[]>}
 */
export function expirarPendentesVencidas(tx, tenantId, { recursoId = null, agora, motivo }) {
  return tx.$queryRaw`
    UPDATE modulo_agenda.reserva
    SET
      estado = ${ESTADOS_DA_RESERVA.CANCELADA},
      cancelada_em = ${agora}::timestamptz,
      motivo_cancelamento = ${motivo},
      updated_at = CURRENT_TIMESTAMP
    WHERE
      tenant_id = ${tenantId}::uuid
      AND estado = ${ESTADOS_DA_RESERVA.PENDENTE}
      AND expira_em <= ${agora}::timestamptz
      AND (
        ${recursoId}::uuid IS NULL
        OR recurso_id = ${recursoId}::uuid
      )
    RETURNING
      ${COLUNAS}
  `;
}

/**
 * Grava a reserva. A restrição de exclusão (horário) e o índice único da chave viram
 * `{ conflito }`; a transação fica inválida e quem chama deve desfazê-la (lançando).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ recursoId: string, servicoId: string | null, pessoaId: string | null,
 *   oportunidadeId: string | null, inicio: Date, fim: Date, ocupadoAte: Date, estado: string, expiraEm: Date | null, origem: string,
 *   chave: string, criadoPorId: string | null, confirmadaEm: Date | null }} dados
 * @returns {Promise<ReservaRow | ConflitoDeGravacao>}
 */
export async function inserirReserva(tx, tenantId, dados) {
  try {
    return await tx.$queryRaw`
      INSERT INTO
        modulo_agenda.reserva (
          tenant_id,
          recurso_id,
          servico_id,
          pessoa_id,
          oportunidade_id,
          inicio,
          fim,
          ocupado_ate,
          estado,
          expira_em,
          origem,
          chave_idempotencia,
          criado_por_id,
          confirmada_em
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.recursoId}::uuid,
          ${dados.servicoId}::uuid,
          ${dados.pessoaId}::uuid,
          ${dados.oportunidadeId}::uuid,
          ${dados.inicio}::timestamptz,
          ${dados.fim}::timestamptz,
          ${dados.ocupadoAte}::timestamptz,
          ${dados.estado},
          ${dados.expiraEm}::timestamptz,
          ${dados.origem},
          ${dados.chave},
          ${dados.criadoPorId}::uuid,
          ${dados.confirmadaEm}::timestamptz
        )
      RETURNING
        ${COLUNAS}
    `.then(primeiro);
  } catch (erro) {
    return conflitoOuLanca(erro);
  }
}

/**
 * Troca o estado (confirmar ou cancelar).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {{ estado: string, confirmadaEm?: Date | null, canceladaEm?: Date | null,
 *   motivo?: string | null, canceladaPorId?: string | null }} mudanca
 * @returns {Promise<ReservaRow>}
 */
export function mudarEstadoDaReserva(tx, tenantId, reservaId, mudanca) {
  return tx.$queryRaw`
    UPDATE modulo_agenda.reserva
    SET
      estado = ${mudanca.estado},
      confirmada_em = COALESCE(${mudanca.confirmadaEm ?? null}::timestamptz, confirmada_em),
      cancelada_em = ${mudanca.canceladaEm ?? null}::timestamptz,
      motivo_cancelamento = ${mudanca.motivo ?? null},
      cancelada_por_id = ${mudanca.canceladaPorId ?? null}::uuid,
      updated_at = CURRENT_TIMESTAMP
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${reservaId}::uuid
    RETURNING
      ${COLUNAS}
  `.then(primeiro);
}

/**
 * Muda o horário (remarcar). A restrição de exclusão vale também aqui.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {{ inicio: Date, fim: Date, ocupadoAte: Date }} horario
 * @returns {Promise<ReservaRow | ConflitoDeGravacao>}
 */
export async function mudarHorarioDaReserva(tx, tenantId, reservaId, { inicio, fim, ocupadoAte }) {
  try {
    return await tx.$queryRaw`
      UPDATE modulo_agenda.reserva
      SET
        inicio = ${inicio}::timestamptz,
        fim = ${fim}::timestamptz,
        ocupado_ate = ${ocupadoAte}::timestamptz,
        confirmada_pelo_cliente_em = NULL,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${reservaId}::uuid
      RETURNING
        ${COLUNAS}
    `.then(primeiro);
  } catch (erro) {
    return conflitoOuLanca(erro);
  }
}

/**
 * Se o recurso tem alguma reserva (qualquer estado): a FK não deixa excluí-lo.
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<boolean>}
 */
export async function recursoTemReservas(tenantId, recursoId) {
  const [linha] = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        EXISTS (
          SELECT
            1
          FROM
            modulo_agenda.reserva
          WHERE
            tenant_id = ${tenantId}::uuid
            AND recurso_id = ${recursoId}::uuid
        ) AS tem
    `,
  );

  return linha.tem;
}
