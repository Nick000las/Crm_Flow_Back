/**
 * @file ADAPTER: chaves do bot (`config_bot` e `config_bot_canal`, migration 0062) e leitura dos canais para a tela.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * ADAPTER: chaves do bot. Tudo passa por `getTenantClient` (RLS) e filtra
 * `tenant_id`. Sem cache: o service lê a cada mensagem, para que desligar
 * valha na hora.
 *
 * @typedef {{ id: string, nome: string, estado: string, ligado: boolean }} CanalComChaveDoBot
 */

/**
 * Lê a chave geral e a do canal numa consulta só. Sem linha, a geral é
 * desligada e a do canal segue a existência do canal (canal de outro tenant
 * ou inexistente dá `false`).
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @returns {Promise<{ geral: boolean, canal: boolean }>}
 */
export function lerChavesDoBot(tenantId, canalId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        COALESCE(
          (
            SELECT
              cb.ligado
            FROM
              modulo_atendimento.config_bot AS cb
            WHERE
              cb.tenant_id = ${tenantId}::uuid
          ),
          FALSE
        ) AS geral,
        COALESCE(
          (
            SELECT
              cbc.ligado
            FROM
              modulo_atendimento.config_bot_canal AS cbc
            WHERE
              cbc.tenant_id = ${tenantId}::uuid
              AND cbc.canal_id = ${canalId}::uuid
          ),
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.canais AS c
            WHERE
              c.tenant_id = ${tenantId}::uuid
              AND c.id = ${canalId}::uuid
          )
        ) AS canal
    `;

    return /** @type {{ geral: boolean, canal: boolean }[]} */ (linhas)[0];
  });
}

/**
 * @param {string} tenantId
 * @returns {Promise<boolean>}
 */
export function lerChaveGeral(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        ligado
      FROM
        modulo_atendimento.config_bot
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    return /** @type {{ ligado: boolean }[]} */ (linhas)[0]?.ligado ?? false;
  });
}

/**
 * @param {string} tenantId
 * @param {string} canalId
 * @returns {Promise<{ id: string, nome: string, estado: string } | null>}
 */
export function buscarCanalDoTenant(tenantId, canalId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        id::text,
        nome,
        estado
      FROM
        modulo_atendimento.canais
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${canalId}::uuid
    `;

    return /** @type {{ id: string, nome: string, estado: string }[]} */ (linhas)[0] ?? null;
  });
}

/**
 * Canais do tenant com a chave do canal. Canal sem linha aparece ligado.
 *
 * @param {string} tenantId
 * @returns {Promise<CanalComChaveDoBot[]>}
 */
export function listarCanaisComChave(tenantId) {
  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {CanalComChaveDoBot[]} */ (
        await tx.$queryRaw`
          SELECT
            c.id::text,
            c.nome,
            c.estado,
            COALESCE(cbc.ligado, TRUE) AS ligado
          FROM
            modulo_atendimento.canais AS c
            LEFT JOIN modulo_atendimento.config_bot_canal AS cbc ON cbc.tenant_id = c.tenant_id
            AND cbc.canal_id = c.id
          WHERE
            c.tenant_id = ${tenantId}::uuid
          ORDER BY
            c.created_at,
            c.id
        `
      ),
  );
}

/**
 * Grava a chave geral. Quem grava é o DONO do próprio tenant.
 *
 * @param {string} tenantId
 * @param {{ ligado: boolean, usuarioId: string }} dados
 */
export function gravarChaveGeral(tenantId, { ligado, usuarioId }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.config_bot (tenant_id, ligado, atualizado_em, atualizado_por)
        VALUES
          (${tenantId}::uuid, ${ligado}, CURRENT_TIMESTAMP, ${usuarioId}::uuid)
        ON CONFLICT (tenant_id) DO UPDATE
        SET
          ligado = EXCLUDED.ligado,
          atualizado_em = EXCLUDED.atualizado_em,
          atualizado_por = EXCLUDED.atualizado_por
      `,
  );
}

/**
 * Grava a chave de um canal.
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @param {{ ligado: boolean, usuarioId: string }} dados
 */
export function gravarChaveDoCanal(tenantId, canalId, { ligado, usuarioId }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.config_bot_canal (tenant_id, canal_id, ligado, atualizado_em, atualizado_por)
        VALUES
          (${tenantId}::uuid, ${canalId}::uuid, ${ligado}, CURRENT_TIMESTAMP, ${usuarioId}::uuid)
        ON CONFLICT (tenant_id, canal_id) DO UPDATE
        SET
          ligado = EXCLUDED.ligado,
          atualizado_em = EXCLUDED.atualizado_em,
          atualizado_por = EXCLUDED.atualizado_por
      `,
  );
}
