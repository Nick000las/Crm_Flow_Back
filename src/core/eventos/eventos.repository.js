/**
 * @file REPOSITORY: consumidores, cursores e falhos (migration 0050). O consumo é job sem usuário e cruza tenants, como o despacho antigo do o…
 */
import { getAdminClient } from '#core/db/tenantClient.js';

import { SEQ_ZERADO } from './constants.js';

/**
 * REPOSITORY: consumidores, cursores e falhos (migration 0050). O consumo é
 * job sem usuário e cruza tenants, como o despacho antigo do outbox: por isso
 * usa o cliente administrativo. Toda query de cursor ou falho filtra
 * `tenant_id` quando o assunto é um tenant.
 *
 * O tempo vem do banco (`CURRENT_TIMESTAMP`), ou do `agora` injetado em teste:
 * `COALESCE(agora, CURRENT_TIMESTAMP)` em toda função.
 *
 * `xid8` não tem tipo no Prisma, e `bigint` viraria `BigInt`: os dois saem
 * como texto (`::text`) e entram como texto convertido (`::xid8`, `::bigint`).
 *
 * @typedef {import('./regras.js').Posicao} Posicao
 * @typedef {Date | null | undefined} Agora
 * @typedef {{
 *   nome: string, fonte: string, inicio_txid: string, varrido_ate: string,
 *   retem_eventos: boolean, ativo: boolean,
 * }} ConsumidorSalvo
 * @typedef {{ txid: string, seq: string, tentativas: number, reserva: string }} CursorReservado
 */

const prisma = () => getAdminClient();

/** @param {Agora} agora */
const momento = (agora) => agora ?? null;

/**
 * Até onde é seguro ler agora: todo xid abaixo do xmin já terminou. Uma
 * transação aberta por muito tempo em QUALQUER lugar do banco segura este
 * ponto, e com ele todos os consumidores. É de propósito: andar além dela
 * poderia pular um evento que ela ainda vai gravar.
 *
 * @param {Agora} agora
 * @returns {Promise<{ ateTxid: string, agora: Date }>}
 */
export async function lerHorizonte(agora) {
  const [linha] = await prisma().$queryRaw`
    SELECT
      pg_snapshot_xmin(pg_current_snapshot())::text AS ate,
      COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP) AS agora
  `;

  return { ateTxid: linha.ate, agora: linha.agora };
}

/**
 * Cria o consumidor que não existe, começando do "agora" (o xmin atual). O
 * que já existe mantém o início, a fonte e o `ativo`, que é decisão do admin.
 *
 * @param {{ nome: string, fonte: string, retemEventos: boolean }} consumidor
 * @returns {Promise<ConsumidorSalvo>}
 */
export async function salvarConsumidor({ nome, fonte, retemEventos }) {
  const [linha] = await prisma().$queryRaw`
    INSERT INTO
      public.evento_consumidor (nome, fonte, inicio_txid, varrido_ate, retem_eventos)
    VALUES
      (
        ${nome},
        ${fonte},
        pg_snapshot_xmin(pg_current_snapshot()),
        pg_snapshot_xmin(pg_current_snapshot()),
        ${retemEventos}
      )
    ON CONFLICT (nome) DO UPDATE
    SET
      retem_eventos = EXCLUDED.retem_eventos
    RETURNING
      nome,
      fonte,
      inicio_txid::text,
      varrido_ate::text,
      retem_eventos,
      ativo
  `;

  return linha;
}

/**
 * @param {string} nome
 * @returns {Promise<ConsumidorSalvo | undefined>}
 */
export async function buscarConsumidor(nome) {
  const [linha] = await prisma().$queryRaw`
    SELECT
      nome,
      fonte,
      inicio_txid::text,
      varrido_ate::text,
      retem_eventos,
      ativo
    FROM
      public.evento_consumidor
    WHERE
      nome = ${nome}
  `;

  return linha;
}

/**
 * Ponto de partida da descoberta de tenants: o menor entre a varredura do
 * consumidor e o cursor mais atrasado dele.
 *
 * @param {string} nome
 * @returns {Promise<string>}
 */
export async function posicaoMinimaDoConsumidor(nome) {
  const [linha] = await prisma().$queryRaw`
    SELECT
      LEAST(
        k.varrido_ate,
        (
          SELECT
            COALESCE(c.ultimo_txid, k.inicio_txid)
          FROM
            public.evento_cursor c
          WHERE
            c.consumidor = k.nome
          ORDER BY
            COALESCE(c.ultimo_txid, k.inicio_txid)
          LIMIT
            1
        )
      )::text AS desde
    FROM
      public.evento_consumidor k
    WHERE
      k.nome = ${nome}
  `;

  return linha.desde;
}

/**
 * Dá linha de cursor aos tenants descobertos (sem posição: vale o início do
 * consumidor) e devolve os que têm linha, do atendido há mais tempo ao mais
 * recente, para um tenant com muito evento não tomar a vez dos outros.
 *
 * @param {string} nome
 * @param {string[]} tenantIds
 * @returns {Promise<string[]>}
 */
export async function garantirCursores(nome, tenantIds) {
  if (tenantIds.length === 0) {
    return [];
  }

  await prisma().$executeRaw`
    INSERT INTO
      public.evento_cursor (consumidor, tenant_id)
    SELECT
      ${nome},
      t.id
    FROM
      tenants t
    WHERE
      t.id = ANY (${tenantIds}::UUID[])
    ON CONFLICT (consumidor, tenant_id) DO NOTHING
  `;

  const linhas = await prisma().$queryRaw`
    SELECT
      tenant_id::text
    FROM
      public.evento_cursor
    WHERE
      consumidor = ${nome}
      AND tenant_id = ANY (${tenantIds}::UUID[])
    ORDER BY
      atualizado_em,
      tenant_id
  `;

  return linhas.map((linha) => linha.tenant_id);
}

/**
 * Todo tenant sem linha de cursor não tem evento antes de `ateTxid`: os que
 * tinham acabaram de ganhar linha em `garantirCursores`.
 *
 * @param {string} nome
 * @param {string} ateTxid
 */
export function avancarVarredura(nome, ateTxid) {
  return prisma().$executeRaw`
    UPDATE public.evento_consumidor
    SET
      varrido_ate = GREATEST(varrido_ate, ${ateTxid}::xid8)
    WHERE
      nome = ${nome}
  `;
}

/**
 * Cursor de tenant que não apareceu na descoberta não tem evento até
 * `ateTxid`: anda até lá sem ler nada. Sem isso, um tenant parado seguraria
 * o ponto de partida da descoberta de todos.
 *
 * @param {string} nome
 * @param {string[]} descobertos
 * @param {string} ateTxid
 * @param {Agora} agora
 */
export function avancarCursoresOciosos(nome, descobertos, ateTxid, agora) {
  return prisma().$executeRaw`
    UPDATE public.evento_cursor c
    SET
      ultimo_txid = ${ateTxid}::xid8,
      ultimo_seq = ${SEQ_ZERADO}::bigint,
      atualizado_em = COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
    FROM
      public.evento_consumidor k
    WHERE
      c.consumidor = ${nome}
      AND k.nome = c.consumidor
      AND c.tenant_id <> ALL (${descobertos}::UUID[])
      AND (
        c.reservado_ate IS NULL
        OR c.reservado_ate < COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
      )
      AND COALESCE(c.ultimo_txid, k.inicio_txid) < ${ateTxid}::xid8
  `;
}

/**
 * Reserva o cursor do tenant: UPDATE condicional, então duas instâncias nunca
 * pegam o mesmo (consumidor, tenant). Respeita a espera depois de uma falha.
 * `reserva` (o `reservado_ate` em texto) identifica esta reserva na confirmação.
 *
 * @param {string} nome
 * @param {string} tenantId
 * @param {number} segundos
 * @param {Agora} agora
 * @returns {Promise<CursorReservado | undefined>}
 */
export async function reservarCursor(nome, tenantId, segundos, agora) {
  const [linha] = await prisma().$queryRaw`
    UPDATE public.evento_cursor c
    SET
      reservado_ate = COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP) + make_interval(secs => ${segundos})
    FROM
      public.evento_consumidor k
    WHERE
      c.consumidor = ${nome}
      AND c.tenant_id = ${tenantId}::uuid
      AND k.nome = c.consumidor
      AND (
        c.reservado_ate IS NULL
        OR c.reservado_ate < COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
      )
      AND (
        c.proxima_em IS NULL
        OR c.proxima_em <= COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
      )
    RETURNING
      COALESCE(c.ultimo_txid, k.inicio_txid)::text AS txid,
      COALESCE(c.ultimo_seq, ${SEQ_ZERADO}::bigint)::text AS seq,
      c.tentativas,
      c.reservado_ate::text AS reserva
  `;

  return linha;
}

/**
 * Anda o cursor até `posicao`, só para a frente (confirmação atrasada não
 * volta o cursor). Zera as tentativas e a espera. Com `renovarSegundos`,
 * estende a reserva de quem está processando.
 *
 * @param {string} nome
 * @param {string} tenantId
 * @param {Posicao} posicao
 * @param {{ renovarSegundos?: number, agora?: Agora }} [opcoes]
 */
export function avancarCursor(nome, tenantId, posicao, { renovarSegundos, agora } = {}) {
  return prisma().$executeRaw`
    UPDATE public.evento_cursor c
    SET
      ultimo_txid = ${posicao.txid}::xid8,
      ultimo_seq = ${posicao.seq}::bigint,
      tentativas = 0,
      proxima_em = NULL,
      atualizado_em = COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP),
      reservado_ate = CASE
        WHEN ${renovarSegundos ?? null}::int IS NULL THEN c.reservado_ate
        ELSE COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP) + make_interval(secs => ${renovarSegundos ?? 0}::int)
      END
    FROM
      public.evento_consumidor k
    WHERE
      c.consumidor = ${nome}
      AND c.tenant_id = ${tenantId}::uuid
      AND k.nome = c.consumidor
      AND (
        COALESCE(c.ultimo_txid, k.inicio_txid),
        COALESCE(c.ultimo_seq, ${SEQ_ZERADO}::bigint)
      ) < (${posicao.txid}::xid8, ${posicao.seq}::bigint)
  `;
}

/**
 * Solta a reserva. Com `reserva`, só a solta se ainda for a mesma: uma
 * confirmação atrasada não solta a reserva de outra instância.
 *
 * @param {string} nome
 * @param {string} tenantId
 * @param {string} [reserva]
 */
export function liberarCursor(nome, tenantId, reserva) {
  return prisma().$executeRaw`
    UPDATE public.evento_cursor
    SET
      reservado_ate = NULL
    WHERE
      consumidor = ${nome}
      AND tenant_id = ${tenantId}::uuid
      AND (
        ${reserva ?? null}::timestamptz IS NULL
        OR reservado_ate = ${reserva ?? null}::timestamptz
      )
  `;
}

/**
 * Falha do evento da vez: conta a tentativa, marca a espera e solta a reserva.
 *
 * @param {string} nome
 * @param {string} tenantId
 * @param {{ tentativas: number, esperaSegundos: number, agora?: Agora }} falha
 */
export function registrarFalha(nome, tenantId, { tentativas, esperaSegundos, agora }) {
  return prisma().$executeRaw`
    UPDATE public.evento_cursor
    SET
      tentativas = ${tentativas},
      reservado_ate = NULL,
      proxima_em = COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP) + make_interval(secs => ${esperaSegundos})
    WHERE
      consumidor = ${nome}
      AND tenant_id = ${tenantId}::uuid
  `;
}

/**
 * Entrega repetida (at-least-once) cai no mesmo registro e o reabre.
 *
 * @param {{
 *   consumidor: string, tenantId: string, fonte: string, eventoId: string,
 *   eventoTxid: string, eventoSeq: string, tipo: string, erroCodigo: string, tentativas: number, agora?: Agora,
 * }} falho
 */
export function gravarFalho({
  consumidor,
  tenantId,
  fonte,
  eventoId,
  eventoTxid,
  eventoSeq,
  tipo,
  erroCodigo,
  tentativas,
  agora,
}) {
  return prisma().$executeRaw`
    INSERT INTO
      public.evento_falho (
        consumidor,
        tenant_id,
        fonte,
        evento_id,
        evento_txid,
        evento_seq,
        tipo,
        erro_codigo,
        tentativas,
        falhou_em
      )
    VALUES
      (
        ${consumidor},
        ${tenantId}::uuid,
        ${fonte},
        ${eventoId}::uuid,
        ${eventoTxid}::xid8,
        ${eventoSeq}::bigint,
        ${tipo},
        ${erroCodigo},
        ${tentativas},
        COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
      )
    ON CONFLICT (consumidor, tenant_id, evento_id) DO UPDATE
    SET
      erro_codigo = EXCLUDED.erro_codigo,
      tentativas = EXCLUDED.tentativas,
      falhou_em = EXCLUDED.falhou_em,
      reprocessado_em = NULL
  `;
}

/**
 * Marca o aviso se o último tiver mais de `horas` (ou nunca houve). Checa e
 * marca no mesmo UPDATE: duas instâncias não avisam duas vezes.
 *
 * @param {string} nome
 * @param {string} tenantId
 * @param {number} horas
 * @param {Agora} agora
 * @returns {Promise<boolean>} se é para avisar agora
 */
export async function marcarAviso(nome, tenantId, horas, agora) {
  const linhas = await prisma().$queryRaw`
    UPDATE public.evento_cursor
    SET
      ultimo_aviso_em = COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
    WHERE
      consumidor = ${nome}
      AND tenant_id = ${tenantId}::uuid
      AND (
        ultimo_aviso_em IS NULL
        OR ultimo_aviso_em <= COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP) - make_interval(hours => ${horas}::int)
      )
    RETURNING
      1 AS marcado
  `;

  return linhas.length > 0;
}

/**
 * @param {{ consumidor: string, tenantId: string }} filtro
 * @returns {Promise<{ evento_id: string, tentativas: number }[]>}
 */
export function listarFalhosPendentes({ consumidor, tenantId }) {
  return prisma().$queryRaw`
    SELECT
      evento_id::text,
      tentativas
    FROM
      public.evento_falho
    WHERE
      consumidor = ${consumidor}
      AND tenant_id = ${tenantId}::uuid
      AND reprocessado_em IS NULL
    ORDER BY
      evento_txid,
      evento_seq
  `;
}

/**
 * @param {{ consumidor: string, tenantId: string, eventoId: string, agora?: Agora }} alvo
 */
export function marcarReprocessado({ consumidor, tenantId, eventoId, agora }) {
  return prisma().$executeRaw`
    UPDATE public.evento_falho
    SET
      reprocessado_em = COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
    WHERE
      consumidor = ${consumidor}
      AND tenant_id = ${tenantId}::uuid
      AND evento_id = ${eventoId}::uuid
  `;
}

/**
 * @param {{ consumidor: string, tenantId: string, eventoId: string, erroCodigo: string, agora?: Agora }} alvo
 */
export function registrarFalhaNoReprocesso({ consumidor, tenantId, eventoId, erroCodigo, agora }) {
  return prisma().$executeRaw`
    UPDATE public.evento_falho
    SET
      tentativas = tentativas + 1,
      erro_codigo = ${erroCodigo},
      falhou_em = COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
    WHERE
      consumidor = ${consumidor}
      AND tenant_id = ${tenantId}::uuid
      AND evento_id = ${eventoId}::uuid
  `;
}

/**
 * Ids que a limpeza preserva: falhos ainda não reprocessados da fonte no tenant.
 *
 * @param {string} fonte
 * @param {string} tenantId
 * @returns {Promise<string[]>}
 */
export async function idsFalhosPreservados(fonte, tenantId) {
  const linhas = await prisma().$queryRaw`
    SELECT DISTINCT
      evento_id::text
    FROM
      public.evento_falho
    WHERE
      fonte = ${fonte}
      AND tenant_id = ${tenantId}::uuid
      AND reprocessado_em IS NULL
  `;

  return linhas.map((linha) => linha.evento_id);
}

/**
 * Menor posição, no tenant, entre os consumidores ATIVOS da fonte que retêm
 * eventos. Sem cursor no tenant, vale o início do consumidor: nada depois
 * dele é apagado. `undefined` quando a fonte não tem consumidor que retém.
 *
 * @param {string} fonte
 * @param {string} tenantId
 * @returns {Promise<Posicao | undefined>}
 */
export async function posicaoMinimaParaLimpeza(fonte, tenantId) {
  const [linha] = await prisma().$queryRaw`
    SELECT
      p.txid::text,
      p.seq::text
    FROM
      (
        SELECT
          COALESCE(c.ultimo_txid, k.inicio_txid) AS txid,
          COALESCE(c.ultimo_seq, ${SEQ_ZERADO}::bigint) AS seq
        FROM
          public.evento_consumidor k
          LEFT JOIN public.evento_cursor c ON c.consumidor = k.nome
          AND c.tenant_id = ${tenantId}::uuid
        WHERE
          k.fonte = ${fonte}
          AND k.ativo
          AND k.retem_eventos
      ) p
    ORDER BY
      p.txid,
      p.seq
    LIMIT
      1
  `;

  return linha;
}
