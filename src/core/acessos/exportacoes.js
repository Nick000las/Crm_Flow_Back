/**
 * @file Registro das exportações de dados (M5 da sprint de negócio): cada exportação vira
 * uma linha no `audit_log` do tenant (append-only), sem os dados. O DONO lê o do próprio
 * tenant; o MASTER, o de qualquer um. Um lugar só para gravar e ler.
 */
import { z } from 'zod';

import { getTenantClient } from '#core/db/tenantClient.js';

import { LIMITES_ACESSO } from './constants.js';

export const ACAO_EXPORTAR = 'exportar';

/** Query das duas leituras (DONO no CRM, MASTER no painel). */
export const paginacaoDasExportacoesSchema = z.object({
  pagina: z.coerce.number().int().positive().default(1),
  tamanho: z.coerce
    .number()
    .int()
    .positive()
    .max(LIMITES_ACESSO.POR_PAGINA_MAX)
    .default(LIMITES_ACESSO.POR_PAGINA_MAX),
});

/**
 * Grava a exportação. Falha aqui derruba a exportação: dado que sai sem
 * registro é o que o registro existe para evitar.
 *
 * @param {{
 *   tenantId: string, usuarioId: string, tipo: string, formato: string,
 *   filtro: Record<string, unknown>, colunas: string[], quantidade: number, ip?: string | null,
 * }} exportacao
 */
export async function registrarExportacao({
  tenantId,
  usuarioId,
  tipo,
  formato,
  filtro,
  colunas,
  quantidade,
  ip = null,
}) {
  const detalhes = JSON.stringify({ formato, filtro, colunas, quantidade });

  await getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        audit_log (tenant_id, usuario_id, acao, entidade, detalhes, ip_origem)
      VALUES
        (
          ${tenantId}::uuid,
          ${usuarioId}::uuid,
          ${ACAO_EXPORTAR},
          ${tipo},
          ${detalhes}::jsonb,
          ${ip}::inet
        )
    `,
  );
}

/**
 * As exportações do tenant, da mais recente para a mais antiga.
 *
 * @param {string} tenantId
 * @param {{ pagina: number, tamanho: number }} paginacao
 */
export async function listarExportacoes(tenantId, { pagina, tamanho }) {
  const { itens, total } = await getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        a.id::text,
        a.usuario_id::text,
        u.nome AS usuario_nome,
        a.entidade,
        a.detalhes,
        a.created_at
      FROM
        audit_log a
        LEFT JOIN usuarios u ON u.tenant_id = a.tenant_id
        AND u.id = a.usuario_id
      WHERE
        a.tenant_id = ${tenantId}::uuid
        AND a.acao = ${ACAO_EXPORTAR}
      ORDER BY
        a.created_at DESC
      LIMIT
        ${tamanho}
      OFFSET
        ${(pagina - 1) * tamanho}
    `;
    const [{ total: contagem }] = await tx.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        audit_log
      WHERE
        tenant_id = ${tenantId}::uuid
        AND acao = ${ACAO_EXPORTAR}
    `;

    return { itens: linhas, total: contagem };
  });

  return {
    itens: itens.map((linha) => ({
      id: linha.id,
      usuarioId: linha.usuario_id,
      usuarioNome: linha.usuario_nome ?? null,
      tipo: linha.entidade,
      formato: linha.detalhes?.formato ?? null,
      filtro: linha.detalhes?.filtro ?? {},
      colunas: linha.detalhes?.colunas ?? [],
      quantidade: linha.detalhes?.quantidade ?? null,
      criadoEm: linha.created_at.toISOString(),
    })),
    total,
    pagina,
    tamanho,
  };
}
