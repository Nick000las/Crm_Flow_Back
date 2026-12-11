/**
 * @file ADAPTER: lead esfriando (M9) — leitura dos dias por status (`crm_option.stale_days`) e a
 * contagem do resumo diário. A regra do cálculo está em `crm-inatividade.sql.js`; a escrita dos
 * dias é `atualizarEtapas` (`crm-options.repository.js`), via `etapa-parametros.service.js`.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import { condicaoEsfriando } from './crm-inatividade.sql.js';
import { FONTE_LEADS } from './crm-lead-read-model.js';
import { pipelinePadraoSql } from './crm-pipelines.repository.js';

/**
 * O pipeline da configuração: o informado ou, sem ele, o padrão.
 *
 * @param {string} tenantId
 * @param {string | null | undefined} pipelineId
 */
function pipelineDaConfiguracao(tenantId, pipelineId) {
  return Prisma.sql`COALESCE(${pipelineId ?? null}::uuid, ${pipelinePadraoSql(tenantId)})`;
}

/**
 * ADAPTER: lead esfriando (M9) — os dias por status (`crm_option.stale_days`)
 * e a contagem do resumo diário. A regra do cálculo está em
 * `crm-inatividade.sql.js`.
 *
 * @typedef {{
 *   id: string, key: string, label: string, color: string | null,
 *   category: string, ativo: boolean, dias: number | null,
 * }} DiasDoStatus
 */

/**
 * Os status de um pipeline (ativos e inativos), na ordem configurada, com os
 * dias. Sem `pipelineId`, o do pipeline padrão.
 *
 * @param {string} tenantId
 * @param {string} [pipelineId]
 * @returns {Promise<DiasDoStatus[]>}
 */
export function buscarDiasPorStatus(tenantId, pipelineId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id,
        key,
        label,
        color,
        category,
        is_active AS ativo,
        stale_days AS dias
      FROM
        modulo_crm.crm_option
      WHERE
        tenant_id = ${tenantId}::uuid
        AND kind = 'status'
        AND pipeline_id = ${pipelineDaConfiguracao(tenantId, pipelineId)}
      ORDER BY
        position,
        created_at,
        id
    `,
  );
}

/**
 * Leads esfriando agora, contados por responsável. Sem responsável, com o
 * responsável desativado ou com o usuário técnico do Assistente (BOT, que
 * não recebe o resumo), cai em `usuario_id = null`.
 *
 * @param {string} tenantId
 * @param {Date} agora
 * @returns {Promise<{ usuario_id: string | null, total: number }[]>}
 */
export function contarEsfriandoPorResponsavel(tenantId, agora) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        CASE
          WHEN u.ativo
          AND u.role <> ${ROLES.BOT} THEN l.usuario_responsavel_id
        END AS usuario_id,
        count(*)::int AS total
      FROM
        ${FONTE_LEADS} l
        LEFT JOIN usuarios u ON u.id = l.usuario_responsavel_id
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND ${condicaoEsfriando(agora)}
      GROUP BY
        1
    `,
  );
}
