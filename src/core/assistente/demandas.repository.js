/**
 * @file SQL das demandas do assistente (M8.2): o tenant só grava (RLS); quem lista é o MASTER.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * O mesmo pedido da mesma empresa, repetido, é uma demanda só.
 *
 * @param {{ tenantId: string, userId: string, alvo: string, pedido: string }} demanda
 */
export const gravarDemanda = ({ tenantId, userId, alvo, pedido }) =>
  getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        public.assistente_demanda (tenant_id, alvo, pedido, criada_por)
      SELECT
        ${tenantId}::uuid,
        ${alvo},
        ${pedido},
        ${userId}::uuid
      WHERE
        NOT EXISTS (
          SELECT
            1
          FROM
            public.assistente_demanda
          WHERE
            tenant_id = ${tenantId}::uuid
            AND alvo = ${alvo}
            AND pedido = ${pedido}
        )
    `,
  );

/** De todos os tenants, da mais nova para a mais antiga. @param {{ page: number, perPage: number }} pagina */
export async function listarDemandas({ page, perPage }) {
  const prisma = getAdminClient();
  const itens = await prisma.$queryRaw`
    SELECT
      d.id::text AS id,
      d.tenant_id::text AS "tenantId",
      t.nome AS "tenantNome",
      d.alvo,
      d.pedido,
      d.criada_em AS "criadaEm"
    FROM
      public.assistente_demanda d
      JOIN public.tenants t ON t.id = d.tenant_id
    ORDER BY
      d.criada_em DESC,
      d.id
    LIMIT
      ${perPage}
    OFFSET
      ${(page - 1) * perPage}
  `;
  const [{ total }] = await prisma.$queryRaw`
    SELECT
      count(*)::int AS total
    FROM
      public.assistente_demanda
  `;

  return { itens, total, page, perPage };
}
