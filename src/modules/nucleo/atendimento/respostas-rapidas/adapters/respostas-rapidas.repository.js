/**
 * @file ADAPTER: respostas rápidas do tenant (S2-G03, INB-05; migration 0196), sempre pela RLS do
 * tenant. As regras (papel, mensagens) ficam no service; aqui ficam o teto do catálogo e o atalho
 * único sob lock, para duas requisições ao mesmo tempo não passarem do limite.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

const PRIMEIRA_LINHA = 0;

/**
 * @typedef {{ id: string, atalho: string, titulo: string, texto: string, ativa: boolean }} RespostaRapida
 */

/**
 * Lock de transação por tenant: serializa criar e renomear o atalho (teto e unicidade).
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 */
async function travarCatalogo(tx, tenantId) {
  await tx.$executeRaw`
    SELECT
      pg_advisory_xact_lock(hashtextextended (${`respostas-rapidas:${tenantId}`}, 0))
  `;
}

/**
 * As respostas do tenant, por atalho.
 *
 * @param {string} tenantId
 * @param {{ incluirDesativadas: boolean }} opcoes
 * @returns {Promise<RespostaRapida[]>}
 */
export function listarRespostas(tenantId, { incluirDesativadas }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        r.id::text AS id,
        r.atalho,
        r.titulo,
        r.texto,
        r.ativa
      FROM
        modulo_atendimento.respostas_rapidas r
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND (
          ${incluirDesativadas}::boolean
          OR r.ativa
        )
      ORDER BY
        r.atalho,
        r.id
    `,
  );
}

/**
 * Cria a resposta, recusando atalho repetido e catálogo cheio (sob lock).
 *
 * @param {string} tenantId
 * @param {{ atalho: string, titulo: string, texto: string, autorId: string, limite: number }} dados
 * @returns {Promise<{ resposta: RespostaRapida } | { recusa: 'repetido' | 'limite' }>}
 */
export function criarResposta(tenantId, { atalho, titulo, texto, autorId, limite }) {
  return getTenantClient(tenantId, async (tx) => {
    await travarCatalogo(tx, tenantId);

    const [{ total, repetido }] = await tx.$queryRaw`
      SELECT
        count(*)::int AS total,
        coalesce(bool_or(r.atalho = ${atalho}), FALSE) AS repetido
      FROM
        modulo_atendimento.respostas_rapidas r
      WHERE
        r.tenant_id = ${tenantId}::uuid
    `;

    if (repetido) {
      return { recusa: 'repetido' };
    }

    if (total >= limite) {
      return { recusa: 'limite' };
    }

    const linhas = await tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.respostas_rapidas (tenant_id, atalho, titulo, texto, criada_por)
      VALUES
        (
          ${tenantId}::uuid,
          ${atalho},
          ${titulo},
          ${texto},
          (
            SELECT
              u.id
            FROM
              public.usuarios u
            WHERE
              u.tenant_id = ${tenantId}::uuid
              AND u.id = ${autorId}::uuid
          )
        )
      RETURNING
        id::text AS id,
        atalho,
        titulo,
        texto,
        ativa
    `;

    return { resposta: linhas[PRIMEIRA_LINHA] };
  });
}

/**
 * Muda a resposta; `null` no resultado quando ela não existe neste tenant.
 *
 * @param {string} tenantId
 * @param {string} respostaId
 * @param {{ atalho?: string, titulo?: string, texto?: string, ativa?: boolean }} mudanca
 * @returns {Promise<{ resposta: RespostaRapida } | { recusa: 'repetido' | 'inexistente' }>}
 */
export function atualizarResposta(tenantId, respostaId, mudanca) {
  return getTenantClient(tenantId, async (tx) => {
    await travarCatalogo(tx, tenantId);

    if (mudanca.atalho !== undefined) {
      const [{ repetido }] = await tx.$queryRaw`
        SELECT
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.respostas_rapidas r
            WHERE
              r.tenant_id = ${tenantId}::uuid
              AND r.atalho = ${mudanca.atalho}
              AND r.id <> ${respostaId}::uuid
          ) AS repetido
      `;

      if (repetido) {
        return { recusa: 'repetido' };
      }
    }

    const linhas = await tx.$queryRaw`
      UPDATE modulo_atendimento.respostas_rapidas r
      SET
        atalho = coalesce(${mudanca.atalho ?? null}, r.atalho),
        titulo = coalesce(${mudanca.titulo ?? null}, r.titulo),
        texto = coalesce(${mudanca.texto ?? null}, r.texto),
        ativa = coalesce(${mudanca.ativa ?? null}::boolean, r.ativa),
        updated_at = CURRENT_TIMESTAMP
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.id = ${respostaId}::uuid
      RETURNING
        r.id::text AS id,
        r.atalho,
        r.titulo,
        r.texto,
        r.ativa
    `;

    return linhas[PRIMEIRA_LINHA]
      ? { resposta: linhas[PRIMEIRA_LINHA] }
      : { recusa: 'inexistente' };
  });
}

/**
 * Apaga a resposta.
 *
 * @param {string} tenantId
 * @param {string} respostaId
 * @returns {Promise<boolean>} `false` quando ela não existe neste tenant
 */
export function apagarResposta(tenantId, respostaId) {
  return getTenantClient(
    tenantId,
    async (tx) =>
      (await tx.$executeRaw`
        DELETE FROM modulo_atendimento.respostas_rapidas r
        WHERE
          r.tenant_id = ${tenantId}::uuid
          AND r.id = ${respostaId}::uuid
      `) > 0,
  );
}
