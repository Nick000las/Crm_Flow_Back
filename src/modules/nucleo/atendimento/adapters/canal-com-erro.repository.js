/**
 * @file ADAPTER: muda o canal para `erro` (só se ainda não estiver) e lista quem avisar além do
 * DONO do tenant: os MASTER ativos da plataforma.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import { ESTADOS_DO_CANAL } from '../constants.js';

/**
 * UPDATE condicional: só quem mudou de fato recebe a linha de volta, então
 * duas chamadas ao mesmo tempo mudam e avisam uma vez só. `updated_at` volta
 * para ser a versão do ciclo (a chave da notificação).
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @returns {Promise<{ nome: string, versao: string } | null>} `null` se já estava em `erro` ou não existe
 */
export function mudarCanalParaErro(tenantId, canalId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ nome: string, versao: string }[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.canais
        SET
          estado = ${ESTADOS_DO_CANAL.ERRO},
          updated_at = now()
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${canalId}::uuid
          AND estado <> ${ESTADOS_DO_CANAL.ERRO}
        RETURNING
          nome,
          (
            extract(
              epoch
              FROM
                updated_at
            ) * 1000000
          )::bigint::text AS versao
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * MASTER ativos, com o tenant de cada um: a notificação do MASTER é gravada
 * no tenant dele, que é onde o sino dele lê.
 *
 * @returns {Promise<{ id: string, tenantId: string }[]>}
 */
export async function listarMasterAtivos() {
  return /** @type {{ id: string, tenantId: string }[]} */ (
    await getAdminClient().$queryRaw`
      SELECT
        id::text,
        tenant_id::text AS "tenantId"
      FROM
        usuarios
      WHERE
        role = ${ROLES.MASTER}
        AND ativo = TRUE
      ORDER BY
        id
    `
  );
}
