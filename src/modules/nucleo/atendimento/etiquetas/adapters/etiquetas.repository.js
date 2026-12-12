/**
 * @file ADAPTER: catálogo de etiquetas de conversa e o vínculo conversa ↔ etiqueta (S2-A07, INB-20;
 * migrations 0125 e 0126), sempre pela RLS do tenant. Grava o evento do C1 na mesma transação do
 * vínculo. As regras (papel, visibilidade da conversa, mensagens) ficam no service; aqui ficam os
 * limites sob lock, para duas requisições ao mesmo tempo não passarem do teto.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import {
  eventoConversaEtiquetada,
  eventoEtiquetaRemovida,
} from '#modules/nucleo/atendimento/eventos/payloads.js';
import { condicaoDoResponsavel } from '#modules/nucleo/atendimento/inbox/adapters/inbox.repository.js';

import { RESULTADOS_DA_ETIQUETA } from '../constants.js';

const PRIMEIRA_LINHA = 0;

/**
 * @typedef {{ id: string, nome: string, cor: string, ativa: boolean }} EtiquetaDoCatalogo
 */

/**
 * Lock de transação por tenant: serializa criar e renomear etiqueta (limite e nome único).
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 */
async function travarCatalogo(tx, tenantId) {
  await tx.$executeRaw`
    SELECT
      pg_advisory_xact_lock(hashtextextended (${`etiquetas:${tenantId}`}, 0))
  `;
}

/**
 * O catálogo do tenant, por nome.
 *
 * @param {string} tenantId
 * @param {{ incluirDesativadas: boolean }} opcoes
 * @returns {Promise<EtiquetaDoCatalogo[]>}
 */
export function listarEtiquetas(tenantId, { incluirDesativadas }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        e.id::text AS id,
        e.nome,
        e.cor,
        e.ativa
      FROM
        modulo_atendimento.etiquetas e
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND (
          ${incluirDesativadas}::boolean
          OR e.ativa
        )
      ORDER BY
        lower(e.nome),
        e.id
    `,
  );
}

/**
 * Uma etiqueta do tenant, ou `null`.
 *
 * @param {string} tenantId
 * @param {string} etiquetaId
 * @returns {Promise<EtiquetaDoCatalogo | null>}
 */
export function buscarEtiqueta(tenantId, etiquetaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        e.id::text AS id,
        e.nome,
        e.cor,
        e.ativa
      FROM
        modulo_atendimento.etiquetas e
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.id = ${etiquetaId}::uuid
    `;

    return linhas[PRIMEIRA_LINHA] ?? null;
  });
}

/**
 * Uma etiqueta ATIVA pelo nome (sem diferenciar maiúscula): o que o bot usa. Nunca cria.
 *
 * @param {string} tenantId
 * @param {string} nome
 * @returns {Promise<EtiquetaDoCatalogo | null>}
 */
export function buscarEtiquetaPeloNome(tenantId, nome) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        e.id::text AS id,
        e.nome,
        e.cor,
        e.ativa
      FROM
        modulo_atendimento.etiquetas e
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND lower(e.nome) = lower(${nome})
    `;

    return linhas[PRIMEIRA_LINHA] ?? null;
  });
}

/**
 * Cria a etiqueta sob o lock do catálogo. Devolve a etiqueta, ou o motivo da recusa: `repetida`
 * (mesmo nome, sem diferenciar maiúscula) ou `limite` (catálogo cheio, contando as desativadas).
 *
 * @param {string} tenantId
 * @param {{ nome: string, cor: string, limite: number }} dados
 * @returns {Promise<{ etiqueta: EtiquetaDoCatalogo } | { recusa: 'repetida' | 'limite' }>}
 */
export function criarEtiqueta(tenantId, { nome, cor, limite }) {
  return getTenantClient(tenantId, async (tx) => {
    await travarCatalogo(tx, tenantId);

    const [{ total, repetidas }] = await tx.$queryRaw`
      SELECT
        COUNT(*)::int AS total,
        (
          COUNT(*) FILTER (
            WHERE
              lower(nome) = lower(${nome})
          )
        )::int AS repetidas
      FROM
        modulo_atendimento.etiquetas
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    if (repetidas > 0) {
      return { recusa: 'repetida' };
    }

    if (total >= limite) {
      return { recusa: 'limite' };
    }

    const [etiqueta] = await tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.etiquetas (tenant_id, nome, cor)
      VALUES
        (${tenantId}::uuid, ${nome}, ${cor})
      RETURNING
        id::text AS id,
        nome,
        cor,
        ativa
    `;

    return { etiqueta };
  });
}

/**
 * Muda nome, cor ou situação sob o lock do catálogo. `null`: a etiqueta não existe no tenant;
 * `repetida`: o novo nome já é de outra.
 *
 * @param {string} tenantId
 * @param {string} etiquetaId
 * @param {{ nome?: string, cor?: string, ativa?: boolean }} mudanca
 * @returns {Promise<{ etiqueta: EtiquetaDoCatalogo } | { recusa: 'repetida' | 'inexistente' }>}
 */
export function atualizarEtiqueta(tenantId, etiquetaId, { nome, cor, ativa }) {
  return getTenantClient(tenantId, async (tx) => {
    await travarCatalogo(tx, tenantId);

    if (nome !== undefined) {
      const repetidas = await tx.$queryRaw`
        SELECT
          1
        FROM
          modulo_atendimento.etiquetas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND lower(nome) = lower(${nome})
          AND id <> ${etiquetaId}::uuid
      `;

      if (repetidas.length > 0) {
        return { recusa: 'repetida' };
      }
    }

    const linhas = await tx.$queryRaw`
      UPDATE modulo_atendimento.etiquetas
      SET
        nome = COALESCE(${nome ?? null}, nome),
        cor = COALESCE(${cor ?? null}, cor),
        ativa = COALESCE(${ativa ?? null}::boolean, ativa)
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${etiquetaId}::uuid
      RETURNING
        id::text AS id,
        nome,
        cor,
        ativa
    `;

    return linhas[PRIMEIRA_LINHA]
      ? { etiqueta: linhas[PRIMEIRA_LINHA] }
      : { recusa: 'inexistente' };
  });
}

/**
 * Trava a linha da conversa (serializa o limite por conversa) e confirma que ela existe no tenant.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} conversaId
 */
async function travarConversa(tx, tenantId, conversaId) {
  const linhas = await tx.$queryRaw`
    SELECT
      id
    FROM
      modulo_atendimento.conversas
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${conversaId}::uuid
    FOR UPDATE
  `;

  return linhas.length > 0;
}

/**
 * Põe a etiqueta na conversa. Idempotente: já posta devolve `ja_estava` sem evento. Etiqueta
 * desativada ou inexistente no tenant é recusada, e a conversa não passa do limite de etiquetas.
 * O evento `conversa.etiquetada` entra na mesma transação, só quando o vínculo é novo.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, etiquetaId: string, origem: string, usuarioId?: string | null, limite: number }} pedido
 * @returns {Promise<string>} um valor de `RESULTADOS_DA_ETIQUETA`
 */
export function aplicarEtiqueta(
  tenantId,
  { conversaId, etiquetaId, origem, usuarioId = null, limite },
) {
  return getTenantClient(tenantId, async (tx) => {
    if (!(await travarConversa(tx, tenantId, conversaId))) {
      return RESULTADOS_DA_ETIQUETA.SEM_CONVERSA;
    }

    const etiquetas = await tx.$queryRaw`
      SELECT
        ativa
      FROM
        modulo_atendimento.etiquetas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${etiquetaId}::uuid
    `;

    if (etiquetas.length === 0) {
      return RESULTADOS_DA_ETIQUETA.SEM_ETIQUETA;
    }

    const [{ total, jaTem }] = await tx.$queryRaw`
      SELECT
        COUNT(*)::int AS total,
        (
          COUNT(*) FILTER (
            WHERE
              etiqueta_id = ${etiquetaId}::uuid
          )
        )::int AS "jaTem"
      FROM
        modulo_atendimento.conversa_etiquetas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND conversa_id = ${conversaId}::uuid
    `;

    if (jaTem > 0) {
      return RESULTADOS_DA_ETIQUETA.JA_ESTAVA;
    }

    if (!etiquetas[PRIMEIRA_LINHA].ativa) {
      return RESULTADOS_DA_ETIQUETA.DESATIVADA;
    }

    if (total >= limite) {
      return RESULTADOS_DA_ETIQUETA.LIMITE_DA_CONVERSA;
    }

    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.conversa_etiquetas (tenant_id, conversa_id, etiqueta_id, origem, aplicada_por)
      VALUES
        (${tenantId}::uuid, ${conversaId}::uuid, ${etiquetaId}::uuid, ${origem}, ${usuarioId}::uuid)
    `;

    await publicarEventos(tx, tenantId, [
      eventoConversaEtiquetada({ conversaId, etiquetaId, origem, usuarioId }),
    ]);

    return RESULTADOS_DA_ETIQUETA.APLICADA;
  });
}

/**
 * Tira a etiqueta da conversa. Idempotente: sem vínculo devolve `ja_estava` sem evento. Etiqueta
 * desativada pode ser tirada (é como a equipe limpa o que ficou).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, etiquetaId: string, origem: string, usuarioId?: string | null }} pedido
 * @returns {Promise<string>} um valor de `RESULTADOS_DA_ETIQUETA`
 */
export function removerEtiqueta(tenantId, { conversaId, etiquetaId, origem, usuarioId = null }) {
  return getTenantClient(tenantId, async (tx) => {
    if (!(await travarConversa(tx, tenantId, conversaId))) {
      return RESULTADOS_DA_ETIQUETA.SEM_CONVERSA;
    }

    const apagadas = await tx.$executeRaw`
      DELETE FROM modulo_atendimento.conversa_etiquetas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND conversa_id = ${conversaId}::uuid
        AND etiqueta_id = ${etiquetaId}::uuid
    `;

    if (apagadas === 0) {
      return RESULTADOS_DA_ETIQUETA.JA_ESTAVA;
    }

    await publicarEventos(tx, tenantId, [
      eventoEtiquetaRemovida({ conversaId, etiquetaId, origem, usuarioId }),
    ]);

    return RESULTADOS_DA_ETIQUETA.REMOVIDA;
  });
}

/**
 * As etiquetas de cada conversa (uma consulta para a página inteira), por nome.
 *
 * @param {string} tenantId
 * @param {string[]} conversaIds
 * @returns {Promise<Map<string, EtiquetaDoCatalogo[]>>}
 */
export async function listarEtiquetasDasConversas(tenantId, conversaIds) {
  const porConversa = new Map();

  if (conversaIds.length === 0) {
    return porConversa;
  }

  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ce.conversa_id::text AS "conversaId",
        e.id::text AS id,
        e.nome,
        e.cor,
        e.ativa
      FROM
        modulo_atendimento.conversa_etiquetas ce
        JOIN modulo_atendimento.etiquetas e ON e.tenant_id = ce.tenant_id
        AND e.id = ce.etiqueta_id
      WHERE
        ce.tenant_id = ${tenantId}::uuid
        AND ce.conversa_id = ANY (${conversaIds}::UUID[])
      ORDER BY
        lower(e.nome),
        e.id
    `,
  );

  for (const { conversaId, ...etiqueta } of linhas) {
    porConversa.set(conversaId, [...(porConversa.get(conversaId) ?? []), etiqueta]);
  }

  return porConversa;
}

/**
 * Quantas conversas NÃO resolvidas cada etiqueta tem, só entre as que o leitor vê (o recorte do
 * inbox, EQP-06). Etiqueta sem conversa fica de fora (o service completa com zero).
 *
 * @param {string} tenantId
 * @param {import('../../inbox/adapters/inbox.repository.js').RecorteDeResponsavel} recorte
 * @returns {Promise<Map<string, number>>}
 */
export async function contarConversasPorEtiqueta(tenantId, recorte) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ce.etiqueta_id::text AS "etiquetaId",
        COUNT(*)::int AS total
      FROM
        modulo_atendimento.conversa_etiquetas ce
        JOIN modulo_atendimento.conversas v ON v.tenant_id = ce.tenant_id
        AND v.id = ce.conversa_id
      WHERE
        ce.tenant_id = ${tenantId}::uuid
        AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA}
        AND ${condicaoDoResponsavel(recorte)}
      GROUP BY
        ce.etiqueta_id
    `,
  );

  return new Map(linhas.map((linha) => [linha.etiquetaId, linha.total]));
}
