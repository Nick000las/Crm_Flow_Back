/**
 * @file Persistência da configuração por tenant (migration 0106): a linha atual de cada chave e
 * o histórico de versões, sempre pela RLS do tenant e com `tenant_id` explícito. Não decide
 * permissão, versão esperada nem validade do valor: isso é do service.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Transacao
 * @typedef {{
 *   versao: number, versaoEsquema: number, valor: unknown,
 *   atualizadoPor: string | null, atualizadoEm: Date,
 * }} LinhaAtual
 * @typedef {{
 *   versao: number, versaoEsquema: number, valor: unknown, origem: string,
 *   restauradaDe: number | null, usuarioId: string | null, usuarioNome: string | null,
 *   criadoEm: Date,
 * }} LinhaDoHistorico
 */

/**
 * Abre a transação do tenant para o caso de uso de gravação: o service
 * coordena as operações abaixo dentro dela e pode lançar para desfazer tudo.
 *
 * @template T
 * @param {string} tenantId
 * @param {(tx: Transacao) => Promise<T>} casoDeUso
 * @returns {Promise<T>}
 */
export function comTransacaoDaConfiguracao(tenantId, casoDeUso) {
  return getTenantClient(tenantId, casoDeUso);
}

/**
 * Trava (tenant, chave) até o fim da transação: gravações simultâneas da
 * mesma chave passam uma de cada vez, inclusive a primeira de todas.
 *
 * @param {Transacao} tx
 * @param {{ tenantId: string, chave: string }} alvo
 */
export async function travarChave(tx, { tenantId, chave }) {
  await tx.$queryRaw`
    SELECT
      pg_advisory_xact_lock(hashtextextended (${`configuracao:${tenantId}:${chave}`}, 0))::TEXT AS travada
  `;
}

/**
 * @param {Transacao} tx
 * @param {{ tenantId: string, chave: string }} alvo
 * @returns {Promise<LinhaAtual | null>}
 */
export async function buscarAtualNaTransacao(tx, { tenantId, chave }) {
  const linhas = await tx.$queryRaw`
    SELECT
      versao,
      versao_esquema AS "versaoEsquema",
      valor,
      atualizado_por::TEXT AS "atualizadoPor",
      atualizado_em AS "atualizadoEm"
    FROM
      public.configuracao_tenant
    WHERE
      tenant_id = ${tenantId}::uuid
      AND chave = ${chave}
  `;

  return linhas[0] ?? null;
}

/**
 * A linha atual da chave, numa transação própria (leitura).
 *
 * @param {{ tenantId: string, chave: string }} alvo
 * @returns {Promise<LinhaAtual | null>}
 */
export function buscarConfiguracaoAtual(alvo) {
  return getTenantClient(alvo.tenantId, (tx) => buscarAtualNaTransacao(tx, alvo));
}

/**
 * Grava a nova versão: a linha atual (cria ou substitui) e uma linha no
 * histórico, com o mesmo número.
 *
 * @param {Transacao} tx
 * @param {{
 *   tenantId: string, chave: string, versao: number, versaoEsquema: number, valor: unknown,
 *   usuarioId: string | null, origem: string, restauradaDe: number | null,
 * }} versao
 * @returns {Promise<LinhaAtual>}
 */
export async function gravarVersao(tx, versao) {
  const { tenantId, chave, versaoEsquema, usuarioId, origem, restauradaDe } = versao;
  const valor = JSON.stringify(versao.valor);

  await tx.$executeRaw`
    INSERT INTO
      public.configuracao_tenant_versao (
        tenant_id,
        chave,
        versao,
        versao_esquema,
        valor,
        usuario_id,
        origem,
        restaurada_de
      )
    VALUES
      (
        ${tenantId}::uuid,
        ${chave},
        ${versao.versao},
        ${versaoEsquema},
        ${valor}::jsonb,
        ${usuarioId}::uuid,
        ${origem},
        ${restauradaDe}::INTEGER
      )
  `;

  const linhas = await tx.$queryRaw`
    INSERT INTO
      public.configuracao_tenant (tenant_id, chave, versao, versao_esquema, valor, atualizado_por)
    VALUES
      (${tenantId}::uuid, ${chave}, ${versao.versao}, ${versaoEsquema}, ${valor}::jsonb, ${usuarioId}::uuid)
    ON CONFLICT (tenant_id, chave) DO UPDATE
    SET
      versao = EXCLUDED.versao,
      versao_esquema = EXCLUDED.versao_esquema,
      valor = EXCLUDED.valor,
      atualizado_por = EXCLUDED.atualizado_por,
      atualizado_em = CURRENT_TIMESTAMP
    RETURNING
      versao,
      versao_esquema AS "versaoEsquema",
      valor,
      atualizado_por::TEXT AS "atualizadoPor",
      atualizado_em AS "atualizadoEm"
  `;

  return linhas[0];
}

/**
 * Uma versão do histórico pelo número; `null` se não existe no tenant.
 *
 * @param {Transacao} tx
 * @param {{ tenantId: string, chave: string, versao: number }} alvo
 * @returns {Promise<{ versao: number, versaoEsquema: number, valor: unknown } | null>}
 */
export async function buscarVersao(tx, { tenantId, chave, versao }) {
  const linhas = await tx.$queryRaw`
    SELECT
      versao,
      versao_esquema AS "versaoEsquema",
      valor
    FROM
      public.configuracao_tenant_versao
    WHERE
      tenant_id = ${tenantId}::uuid
      AND chave = ${chave}
      AND versao = ${versao}
  `;

  return linhas[0] ?? null;
}

/**
 * As versões mais recentes da chave, da mais nova para a mais antiga, com o
 * nome de quem gravou (usuário do mesmo tenant, pela RLS).
 *
 * @param {{ tenantId: string, chave: string, limite: number }} consulta
 * @returns {Promise<LinhaDoHistorico[]>}
 */
export function listarVersoes({ tenantId, chave, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        v.versao,
        v.versao_esquema AS "versaoEsquema",
        v.valor,
        v.origem,
        v.restaurada_de AS "restauradaDe",
        v.usuario_id::TEXT AS "usuarioId",
        u.nome AS "usuarioNome",
        v.criado_em AS "criadoEm"
      FROM
        public.configuracao_tenant_versao v
        LEFT JOIN usuarios u ON u.tenant_id = v.tenant_id
        AND u.id = v.usuario_id
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.chave = ${chave}
      ORDER BY
        v.versao DESC
      LIMIT
        ${limite}
    `,
  );
}
