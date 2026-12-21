/**
 * @file REPOSITORY da impersonação (M4, migration 0110): pedidos, respostas, encerramento e a
 * trilha. Tenant-scoped (RLS + `tenant_id` no WHERE); só `tenantDaImpersonacao` usa o admin,
 * para o MASTER, que chega pelo id sem o tenant.
 */
import { Prisma } from '@prisma/client';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { ESTADO_IMPERSONACAO } from './constants.js';

/**
 * @typedef {{
 *   id: string, tenant_id: string, solicitante_usuario_id: string, solicitante_email: string,
 *   motivo: string, modo_pedido: string, duracao_pedida_minutos: number, estado: string,
 *   modo: string | null, duracao_minutos: number | null, modulos_sensiveis_pedidos: string[],
 *   modulos_sensiveis: string[] | null, respondido_por: string | null,
 *   respondido_em: Date | null, expira_em: Date, encerrado_em: Date | null,
 *   encerrado_por: string | null, criado_em: Date,
 * }} LinhaImpersonacao
 */

/** Texto fixo deste arquivo — único motivo pra `Prisma.raw`. */
const COLUNAS = Prisma.raw(`
  id::text, tenant_id::text, solicitante_usuario_id::text, solicitante_email, motivo,
  modo_pedido, duracao_pedida_minutos, estado, modo, duracao_minutos,
  modulos_sensiveis_pedidos, modulos_sensiveis, respondido_por::text, respondido_em, expira_em, encerrado_em, encerrado_por::text, criado_em
`);

const PRIMEIRA = 0;
const LIMITE_LISTA = 50;

/**
 * Grava o pedido se o tenant não tem outro pendente ou aprovado ainda
 * vigente. A trava por tenant (advisory, da transação) fecha a corrida de
 * dois pedidos ao mesmo tempo. Devolve `null` quando já há um.
 *
 * @param {string} tenantId
 * @param {{
 *   solicitanteId: string, solicitanteEmail: string, motivo: string, modo: string,
 *   duracaoMinutos: number, modulosSensiveis: string[], expiraEm: Date,
 * }} pedido
 * @returns {Promise<LinhaImpersonacao | null>}
 */
export function inserirPedido(tenantId, pedido) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtext (${`impersonacao:${tenantId}`}))
    `;

    const vigentes = await tx.$queryRaw`
      SELECT
        1
      FROM
        public.impersonacoes
      WHERE
        tenant_id = ${tenantId}::uuid
        AND estado IN (${ESTADO_IMPERSONACAO.PENDENTE}, ${ESTADO_IMPERSONACAO.APROVADA})
        AND expira_em > now()
      LIMIT
        1
    `;

    if (vigentes.length > 0) {
      return null;
    }

    const [linha] = await tx.$queryRaw`
      INSERT INTO
        public.impersonacoes (
          tenant_id,
          solicitante_usuario_id,
          solicitante_email,
          motivo,
          modo_pedido,
          duracao_pedida_minutos,
          modulos_sensiveis_pedidos,
          expira_em
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${pedido.solicitanteId}::uuid,
          ${pedido.solicitanteEmail},
          ${pedido.motivo},
          ${pedido.modo},
          ${pedido.duracaoMinutos},
          ${pedido.modulosSensiveis}::TEXT[],
          ${pedido.expiraEm}
        )
      RETURNING
        ${COLUNAS}
    `;

    return linha;
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<LinhaImpersonacao | null>}
 */
export function buscarImpersonacao(tenantId, id) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        public.impersonacoes
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `,
  ).then((linhas) => linhas[PRIMEIRA] ?? null);
}

/**
 * O tenant de uma impersonação, para as rotas do MASTER (que chegam só pelo
 * id). Admin: o MASTER não tem o tenant no token.
 *
 * @param {string} id
 * @returns {Promise<string | null>}
 */
export async function tenantDaImpersonacao(id) {
  const linhas = await getAdminClient().$queryRaw`
    SELECT
      tenant_id::text
    FROM
      public.impersonacoes
    WHERE
      id = ${id}::uuid
  `;

  return linhas[PRIMEIRA]?.tenant_id ?? null;
}

/**
 * As mais recentes primeiro.
 *
 * @param {string} tenantId
 * @returns {Promise<LinhaImpersonacao[]>}
 */
export function listarImpersonacoes(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        public.impersonacoes
      WHERE
        tenant_id = ${tenantId}::uuid
      ORDER BY
        criado_em DESC
      LIMIT
        ${LIMITE_LISTA}
    `,
  );
}

/**
 * Resposta do DONO a um pedido ainda pendente e no prazo. Aprovada, a
 * sessão passa a valer desde agora pela duração aprovada. `null` se o
 * pedido não está mais pendente (outro respondeu, expirou, foi cancelado).
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{
 *   aprovar: boolean, modo: string | null, duracaoMinutos: number | null,
 *   modulosSensiveis: string[] | null, donoId: string,
 * }} resposta
 * @returns {Promise<LinhaImpersonacao | null>}
 */
export function responderPedido(
  tenantId,
  id,
  { aprovar, modo, duracaoMinutos, modulosSensiveis, donoId },
) {
  const estado = aprovar ? ESTADO_IMPERSONACAO.APROVADA : ESTADO_IMPERSONACAO.RECUSADA;

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      UPDATE public.impersonacoes
      SET
        estado = ${estado},
        modo = ${modo},
        duracao_minutos = ${duracaoMinutos},
        modulos_sensiveis = ${modulosSensiveis}::TEXT[],
        respondido_por = ${donoId}::uuid,
        respondido_em = now(),
        expira_em = CASE
          WHEN ${aprovar} THEN now() + make_interval(mins => ${duracaoMinutos ?? 0}::int)
          ELSE expira_em
        END
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND estado = ${ESTADO_IMPERSONACAO.PENDENTE}
        AND expira_em > now()
      RETURNING
        ${COLUNAS}
    `,
  ).then((linhas) => linhas[PRIMEIRA] ?? null);
}

/**
 * Leva de `de` para `para` (cancelar o pendente, revogar ou encerrar a
 * aprovada) se ainda está vigente. `null` se não estava.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ de: string, para: string, por: string }} mudanca
 * @returns {Promise<LinhaImpersonacao | null>}
 */
export function encerrarImpersonacao(tenantId, id, { de, para, por }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      UPDATE public.impersonacoes
      SET
        estado = ${para},
        encerrado_em = now(),
        encerrado_por = ${por}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND estado = ${de}
        AND expira_em > now()
      RETURNING
        ${COLUNAS}
    `,
  ).then((linhas) => linhas[PRIMEIRA] ?? null);
}

/**
 * @param {string} tenantId
 * @param {{ impersonacaoId: string, metodo: string, rota: string, parametros: object, statusCode: number }} acao
 */
export function inserirAcao(tenantId, { impersonacaoId, metodo, rota, parametros, statusCode }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        public.impersonacao_acoes (tenant_id, impersonacao_id, metodo, rota, parametros, status_code)
      VALUES
        (${tenantId}::uuid, ${impersonacaoId}::uuid, ${metodo}, ${rota}, ${JSON.stringify(parametros)}::jsonb, ${statusCode})
    `,
  );
}

/**
 * Trilha de uma impersonação, as mais recentes primeiro.
 *
 * @param {string} tenantId
 * @param {string} impersonacaoId
 * @param {{ limite: number, offset: number }} pagina
 */
export function listarAcoes(tenantId, impersonacaoId, { limite, offset }) {
  return getTenantClient(tenantId, async (tx) => {
    const itens = await tx.$queryRaw`
      SELECT
        id::text,
        metodo,
        rota,
        parametros,
        status_code,
        criado_em
      FROM
        public.impersonacao_acoes
      WHERE
        tenant_id = ${tenantId}::uuid
        AND impersonacao_id = ${impersonacaoId}::uuid
      ORDER BY
        criado_em DESC
      LIMIT
        ${limite}
      OFFSET
        ${offset}
    `;
    const [{ total }] = await tx.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        public.impersonacao_acoes
      WHERE
        tenant_id = ${tenantId}::uuid
        AND impersonacao_id = ${impersonacaoId}::uuid
    `;

    return { itens, total };
  });
}
