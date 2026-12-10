/**
 * @file Lê e grava a coluna `usuarios.preferencias` (migration 0101) pelo gateway com RLS:
 * toda consulta roda no tenant do token e filtra pelo próprio usuário.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * `null` quando o usuário não existe no tenant (RLS) — o service decide o erro.
 *
 * @param {{ tenantId: string, userId: string }} input
 * @returns {Promise<{ ativo: boolean, role: string, preferencias: unknown } | null>}
 */
export function buscarPreferencias({ tenantId, userId }) {
  return getTenantClient(tenantId, (tx) =>
    tx.usuario.findFirst({
      where: { id: userId, tenantId },
      select: { ativo: true, role: true, preferencias: true },
    }),
  );
}

/**
 * Mescla atômica em dois níveis: cada seção enviada (ex.: `menu`) é unida à
 * seção salva, chave a chave; seções não enviadas ficam como estão. Num só
 * UPDATE, duas abas gravando campos diferentes ao mesmo tempo não se apagam.
 *
 * Só grava para usuário ativo do tenant; devolve `null` quando nenhuma linha
 * mudou.
 *
 * @param {{ tenantId: string, userId: string, alteracoes: Record<string, object> }} input
 * @returns {Promise<{ preferencias: unknown } | null>}
 */
export async function mesclarPreferencias({ tenantId, userId, alteracoes }) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      UPDATE usuarios u
      SET
        preferencias = u.preferencias || (
          SELECT
            COALESCE(
              jsonb_object_agg(
                secao.key,
                CASE
                  WHEN jsonb_typeof(secao.value) = 'object'
                  AND jsonb_typeof(u.preferencias -> secao.key) = 'object' THEN (u.preferencias -> secao.key) || secao.value
                  ELSE secao.value
                END
              ),
              '{}'::jsonb
            )
          FROM
            jsonb_each(${JSON.stringify(alteracoes)}::jsonb) AS secao
        )
      WHERE
        u.id = ${userId}::uuid
        AND u.tenant_id = ${tenantId}::uuid
        AND u.ativo = TRUE
      RETURNING
        u.preferencias
    `,
  );

  return linhas[0] ?? null;
}
