/**
 * @file ADAPTER: o destino da oportunidade do Assistente por ação (`crm_destino_oportunidade`,
 * migration 0094), a oportunidade aberta da pessoa num pipeline e a trava da segunda venda
 * (S1-B07). Só lê e grava: quem decide é o service.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { TRAVA_DA_SEGUNDA_VENDA } from '../constants.js';
import { comTravaNomeada } from './crm-api-publica.repository.js';

const PRIMEIRA_LINHA = 0;

/**
 * @typedef {{
 *   acao: string, pipelineId: string, statusKey: string, atualizadoEm: Date,
 *   pipelineAtivo: boolean, pipelineVisivelOperador: boolean,
 *   etapaAtiva: boolean | null, etapaCategoria: string | null,
 * }} LinhaDeDestino
 */

/**
 * Os destinos gravados, com a situação do pipeline e da etapa (a etapa vem nula
 * se não existir mais; a FK em cascata faz isso só em corrida).
 *
 * @param {string} tenantId
 * @param {string} [acao]  só esta ação
 * @returns {Promise<LinhaDeDestino[]>}
 */
export function buscarDestinos(tenantId, acao) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        d.acao,
        d.pipeline_id::text AS "pipelineId",
        d.status_key AS "statusKey",
        d.atualizado_em AS "atualizadoEm",
        p.is_active AS "pipelineAtivo",
        p.operator_visible AS "pipelineVisivelOperador",
        o.is_active AS "etapaAtiva",
        o.category AS "etapaCategoria"
      FROM
        modulo_crm.crm_destino_oportunidade d
        JOIN modulo_crm.crm_pipeline p ON p.tenant_id = d.tenant_id
        AND p.id = d.pipeline_id
        LEFT JOIN modulo_crm.crm_option o ON o.tenant_id = d.tenant_id
        AND o.kind = d.tipo_opcao
        AND o.pipeline_id = d.pipeline_id
        AND o.key = d.status_key
      WHERE
        d.tenant_id = ${tenantId}::uuid
        AND (
          ${acao ?? null}::VARCHAR IS NULL
          OR d.acao = ${acao ?? null}
        )
      ORDER BY
        d.acao
    `,
  );
}

/**
 * Grava (ou troca) o destino de uma ação. `atualizado_por` só fica se o
 * usuário for do tenant (o MASTER pode não ser): senão, nulo.
 *
 * @param {string} tenantId
 * @param {{ acao: string, pipelineId: string, statusKey: string, usuarioId: string | null }} destino
 */
export function salvarDestino(tenantId, { acao, pipelineId, statusKey, usuarioId }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_crm.crm_destino_oportunidade (tenant_id, acao, pipeline_id, status_key, atualizado_por)
      VALUES
        (
          ${tenantId}::uuid,
          ${acao},
          ${pipelineId}::uuid,
          ${statusKey},
          (
            SELECT
              u.id
            FROM
              public.usuarios u
            WHERE
              u.tenant_id = ${tenantId}::uuid
              AND u.id = ${usuarioId}::uuid
          )
        )
      ON CONFLICT (tenant_id, acao) DO UPDATE
      SET
        pipeline_id = EXCLUDED.pipeline_id,
        status_key = EXCLUDED.status_key,
        atualizado_por = EXCLUDED.atualizado_por,
        atualizado_em = CURRENT_TIMESTAMP
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} acao
 * @returns {Promise<number>} linhas removidas
 */
export function removerDestino(tenantId, acao) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      DELETE FROM modulo_crm.crm_destino_oportunidade
      WHERE
        tenant_id = ${tenantId}::uuid
        AND acao = ${acao}
    `,
  );
}

/**
 * A oportunidade aberta da pessoa no pipeline (categoria `aberto`, fora da
 * lixeira e do arquivo). Com mais de uma, a mais recentemente atualizada.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {string} pipelineId
 * @returns {Promise<{ id: string, status: string, title: string | null, amount: unknown, updated_at: Date } | undefined>}
 */
export function buscarOportunidadeAbertaNoPipeline(tenantId, leadId, pipelineId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        d.id::text,
        d.status,
        d.title,
        d.amount,
        d.updated_at
      FROM
        modulo_crm.crm_deal d
      WHERE
        d.tenant_id = ${tenantId}::uuid
        AND d.lead_id = ${leadId}::uuid
        AND d.pipeline_id = ${pipelineId}::uuid
        AND d.status_category = 'aberto'
        AND d.deleted_at IS NULL
        AND d.archived_at IS NULL
      ORDER BY
        d.updated_at DESC,
        d.id DESC
      LIMIT
        1
    `.then((linhas) => linhas[PRIMEIRA_LINHA]),
  );
}

/**
 * Roda `executar` com a trava por (tenant, pessoa, pipeline): a busca da
 * aberta e a criação acontecem com ela, então a segunda rodada já acha a
 * oportunidade da primeira. Mesma mecânica de `comTravaDoTelefone`.
 *
 * @template T
 * @param {string} tenantId
 * @param {{ pessoaId: string, pipelineId: string }} chave
 * @param {() => Promise<T>} executar
 * @returns {Promise<{ travado: true, valor: T } | { travado: false }>}
 */
export function comTravaDaSegundaVenda(tenantId, { pessoaId, pipelineId }, executar) {
  return comTravaNomeada(
    tenantId,
    `${TRAVA_DA_SEGUNDA_VENDA.PREFIXO}:${tenantId}:${pessoaId}:${pipelineId}`,
    TRAVA_DA_SEGUNDA_VENDA,
    executar,
  );
}
