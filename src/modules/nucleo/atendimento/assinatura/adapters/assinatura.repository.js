/**
 * @file ADAPTER: assinatura do atendente (S2-G08; migration 0200), sempre pela RLS do tenant. É o
 * único leitor e gravador de `config_assinatura_atendente` e `assinatura_do_atendente`. Regras
 * (quem pode mudar o padrão, o que vale por usuário) ficam no service.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

const PRIMEIRA_LINHA = 0;

/**
 * @typedef {{ nome: string | null, doTenant: boolean, doUsuario: boolean | null }} SituacaoDaAssinatura
 */

/**
 * O nome do usuário e as duas preferências (padrão do tenant e a dele). Sem linha do tenant, o
 * padrão é desligado; sem linha do usuário, ele segue o padrão.
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @returns {Promise<SituacaoDaAssinatura | null>}  `null` se o usuário não existe no tenant
 */
export function lerSituacaoDaAssinatura(tenantId, usuarioId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          u.nome,
          coalesce(c.ativa, FALSE) AS "doTenant",
          a.ativa AS "doUsuario"
        FROM
          public.usuarios u
          LEFT JOIN modulo_atendimento.config_assinatura_atendente c ON c.tenant_id = u.tenant_id
          LEFT JOIN modulo_atendimento.assinatura_do_atendente a ON a.tenant_id = u.tenant_id
          AND a.usuario_id = u.id
        WHERE
          u.tenant_id = ${tenantId}::uuid
          AND u.id = ${usuarioId}::uuid
      `
    );

    const linha = linhas[PRIMEIRA_LINHA];

    if (!linha) {
      return null;
    }

    return {
      nome: linha.nome ?? null,
      doTenant: linha.doTenant === true,
      doUsuario: typeof linha.doUsuario === 'boolean' ? linha.doUsuario : null,
    };
  });
}

/**
 * Grava o padrão do tenant (uma linha por tenant).
 *
 * @param {string} tenantId
 * @param {{ ativa: boolean, usuarioId: string }} alteracao
 * @returns {Promise<void>}
 */
export function gravarPadraoDaAssinatura(tenantId, { ativa, usuarioId }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.config_assinatura_atendente (tenant_id, ativa, atualizado_por)
        VALUES
          (${tenantId}::uuid, ${ativa}, ${usuarioId}::uuid)
        ON CONFLICT (tenant_id) DO UPDATE
        SET
          ativa = EXCLUDED.ativa,
          atualizado_por = EXCLUDED.atualizado_por,
          atualizado_em = CURRENT_TIMESTAMP
      `,
  ).then(() => undefined);
}

/**
 * Grava a preferência de um usuário. `ativa = null` apaga a linha: o usuário volta a seguir o
 * padrão do tenant.
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string, ativa: boolean | null }} alteracao
 * @returns {Promise<void>}
 */
export function gravarPreferenciaDaAssinatura(tenantId, { usuarioId, ativa }) {
  return getTenantClient(tenantId, (tx) =>
    ativa === null
      ? tx.$executeRaw`
        DELETE FROM modulo_atendimento.assinatura_do_atendente
        WHERE
          tenant_id = ${tenantId}::uuid
          AND usuario_id = ${usuarioId}::uuid
      `
      : tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.assinatura_do_atendente (tenant_id, usuario_id, ativa)
        VALUES
          (${tenantId}::uuid, ${usuarioId}::uuid, ${ativa})
        ON CONFLICT (tenant_id, usuario_id) DO UPDATE
        SET
          ativa = EXCLUDED.ativa,
          atualizado_em = CURRENT_TIMESTAMP
      `,
  ).then(() => undefined);
}
