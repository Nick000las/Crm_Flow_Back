/**
 * @file ADAPTER: pipelines comerciais (`modulo_crm.crm_pipeline`, migration 0036).
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * ADAPTER: pipelines comerciais (`modulo_crm.crm_pipeline`, migration 0036).
 *
 * @typedef {{
 *   id: string, nome: string, tipo: string, position: number,
 *   padrao: boolean, ativo: boolean, automacao_ativa: boolean,
 *   automacao_origem_id: string | null, automacao_status_inicial: string | null,
 *   automacao_regra_dono: string, automacao_dono_id: string | null, visivel_operador: boolean,
 *   entrada_ativa: boolean, entrada_key: string | null,
 * }} Pipeline
 * @typedef {{
 *   key: string, label: string, color: string, category: string,
 *   staleDays?: number | null, probabilidadePadrao?: number | null,
 * }} StatusInicial
 */

const RETORNO_PIPELINE_SQL = Prisma.raw(
  `id::text, name AS nome, type AS tipo, position, is_default AS padrao, is_active AS ativo,
   auto_create_enabled AS automacao_ativa, auto_create_from_pipeline_id::text AS automacao_origem_id,
   auto_create_initial_status AS automacao_status_inicial,
   auto_create_owner_rule AS automacao_regra_dono, auto_create_owner_id::text AS automacao_dono_id,
   operator_visible AS visivel_operador, entrada_ativa, entrada_status_key AS entrada_key`,
);

/**
 * O pipeline padrão (Vendas), como subconsulta: onde nasce a oportunidade de
 * todo lead novo, e de onde saem as opções de status de `/crm/leads`.
 *
 * @param {string} tenantId
 * @returns {Prisma.Sql}
 */
export function pipelinePadraoSql(tenantId) {
  return Prisma.sql`(
    SELECT p.id FROM modulo_crm.crm_pipeline p
    WHERE p.tenant_id = ${tenantId}::uuid AND p.is_default
  )`;
}

/**
 * @param {string} tenantId
 * @returns {Promise<Pipeline[]>} na ordem configurada
 */
export function buscarPipelines(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${RETORNO_PIPELINE_SQL}
      FROM
        modulo_crm.crm_pipeline
      WHERE
        tenant_id = ${tenantId}::uuid
      ORDER BY
        position,
        created_at,
        id
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {{ nome: string }} dados
 * @returns {Promise<void>}
 */
export function inserirPipelinePadrao(tenantId, { nome, tipo }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_crm.crm_pipeline (tenant_id, name, type, is_default)
      VALUES
        (${tenantId}::uuid, ${nome}, ${tipo}, TRUE)
      ON CONFLICT (tenant_id)
      WHERE
        is_default DO NOTHING
    `,
  );
}

/**
 * Atendimento automático: nasce do pipeline padrão, ligado (decisão F-4).
 *
 * @param {string} tenantId
 * @param {{ nome: string, tipo: string, position: number, statusInicial: string, regraDoDono: string }} dados
 * @returns {Promise<Pipeline>}
 */
export function inserirPipelineDeAtendimento(tenantId, dados) {
  const { nome, tipo, position, statusInicial, regraDoDono } = dados;

  return getTenantClient(tenantId, async (tx) => {
    const [criado] = await tx.$queryRaw`
      INSERT INTO
        modulo_crm.crm_pipeline (
          tenant_id,
          name,
          type,
          position,
          auto_create_enabled,
          auto_create_from_pipeline_id,
          auto_create_initial_status,
          auto_create_owner_rule
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${nome},
          ${tipo},
          ${position},
          TRUE,
          ${pipelinePadraoSql(tenantId)},
          ${statusInicial},
          ${regraDoDono}
        )
      RETURNING
        ${RETORNO_PIPELINE_SQL}
    `;

    return criado;
  });
}

/**
 * Cria respeitando o limite, sob lock por tenant: dois pedidos simultâneos não
 * passam juntos pela contagem.
 *
 * @param {string} tenantId
 * @param {{ nome: string, tipo: string }} dados
 * @param {number} limite
 * @param {StatusInicial[] | ((chavesEmUso: Set<string>) => StatusInicial[])} status
 *   lista inicial, na mesma transação: pipeline sem status não funciona. Em função, recebe as
 *   chaves de status já usadas no tenant, lidas sob o lock, para o service derivar chaves que
 *   não colidam com as de outro funil
 * @returns {Promise<Pipeline | undefined>} `undefined` se o limite já foi atingido
 */
export function inserirPipelineDentroDoLimite(tenantId, { nome, tipo }, limite, status) {
  return getTenantClient(tenantId, async (tx) => {
    await travarPipelines(tx, tenantId);

    const [criado] = await tx.$queryRaw`
      INSERT INTO
        modulo_crm.crm_pipeline (tenant_id, name, type, position)
      SELECT
        ${tenantId}::uuid,
        ${nome},
        ${tipo},
        total
      FROM
        (
          SELECT
            count(*)::int AS total
          FROM
            modulo_crm.crm_pipeline
          WHERE
            tenant_id = ${tenantId}::uuid
        ) atual
      WHERE
        total < ${limite}
      RETURNING
        ${RETORNO_PIPELINE_SQL}
    `;

    if (!criado) {
      return undefined;
    }

    const lista =
      typeof status === 'function' ? status(await buscarChavesDeStatus(tx, tenantId)) : status;

    await tx.$executeRaw`
      INSERT INTO
        modulo_crm.crm_option (
          tenant_id,
          kind,
          pipeline_id,
          key,
          label,
          color,
          category,
          stale_days,
          default_probability,
          position
        )
      SELECT
        ${tenantId}::uuid,
        'status',
        ${criado.id}::uuid,
        o.key,
        o.label,
        o.color,
        o.category,
        o.stale_days,
        o.probabilidade,
        o.posicao - 1
      FROM
        unnest(
          ${lista.map((opcao) => opcao.key)}::VARCHAR[],
          ${lista.map((opcao) => opcao.label)}::VARCHAR[],
          ${lista.map((opcao) => opcao.color)}::VARCHAR[],
          ${lista.map((opcao) => opcao.category)}::VARCHAR[],
          ${lista.map((opcao) => opcao.staleDays ?? null)}::INT[],
          ${lista.map((opcao) => opcao.probabilidadePadrao ?? null)}::SMALLINT[]
        ) WITH ORDINALITY AS o (key, label, color, category, stale_days, probabilidade, posicao)
    `;

    return criado;
  });
}

/**
 * Chaves de status de todos os funis do tenant (ativos ou não), dentro da transação.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @returns {Promise<Set<string>>}
 */
async function buscarChavesDeStatus(tx, tenantId) {
  const linhas = await tx.$queryRaw`
    SELECT DISTINCT
      key
    FROM
      modulo_crm.crm_option
    WHERE
      tenant_id = ${tenantId}::uuid
      AND kind = 'status'
  `;

  return new Set(linhas.map((linha) => linha.key));
}

/** Criar e excluir disputam a contagem: um pedido por tenant de cada vez. */
function travarPipelines(tx, tenantId) {
  const chaveDoLock = `crm-pipelines:${tenantId}`;

  return tx.$executeRaw`
    SELECT
      pg_advisory_xact_lock(hashtextextended (${chaveDoLock}, 0))
  `;
}

/**
 * @param {string} tenantId
 * @returns {Promise<string[]>} ids dos pipelines ocultos para o OPERADOR (D4)
 */
export async function buscarPipelinesOcultos(tenantId) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text
      FROM
        modulo_crm.crm_pipeline
      WHERE
        tenant_id = ${tenantId}::uuid
        AND NOT operator_visible
    `,
  );

  return linhas.map((linha) => linha.id);
}

/**
 * Oportunidades por pipeline, inclusive as arquivadas e as da lixeira.
 *
 * @param {string} tenantId
 * @returns {Promise<Map<string, number>>}
 */
export async function contarOportunidadesPorPipeline(tenantId) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        pipeline_id::text,
        count(*)::int AS total
      FROM
        modulo_crm.crm_deal
      WHERE
        tenant_id = ${tenantId}::uuid
      GROUP BY
        pipeline_id
    `,
  );

  return new Map(linhas.map((linha) => [linha.pipeline_id, linha.total]));
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{
 *   nome: string, ativo: boolean, visivelOperador: boolean, automacaoAtiva: boolean, origemId: string | null,
 *   statusInicial: string | null, regraDoDono: string, donoId: string | null,
 * }} dados  o estado final, já validado pelo service
 * @returns {Promise<Pipeline | undefined>}
 */
export function salvarPipeline(tenantId, id, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const [salvo] = await tx.$queryRaw`
      UPDATE modulo_crm.crm_pipeline
      SET
        name = ${dados.nome},
        is_active = ${dados.ativo},
        operator_visible = ${dados.visivelOperador},
        auto_create_enabled = ${dados.automacaoAtiva},
        auto_create_from_pipeline_id = ${dados.origemId}::uuid,
        auto_create_initial_status = ${dados.statusInicial},
        auto_create_owner_rule = ${dados.regraDoDono},
        auto_create_owner_id = ${dados.donoId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
      RETURNING
        ${RETORNO_PIPELINE_SQL}
    `;

    return salvo;
  });
}

/**
 * Apaga o pipeline e os status dele. Nunca o padrão, nem com oportunidade,
 * nem se outro pipeline nasce dele. A conferência é feita aqui, sob o lock.
 *
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<'removido' | 'nao_encontrado' | 'padrao' | 'em_uso' | 'origem'>}
 */
export function excluirPipeline(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    await travarPipelines(tx, tenantId);

    const [alvo] = await tx.$queryRaw`
      SELECT
        is_default AS padrao,
        EXISTS (
          SELECT
            1
          FROM
            modulo_crm.crm_deal d
          WHERE
            d.tenant_id = p.tenant_id
            AND d.pipeline_id = p.id
        ) AS em_uso,
        EXISTS (
          SELECT
            1
          FROM
            modulo_crm.crm_pipeline o
          WHERE
            o.tenant_id = p.tenant_id
            AND o.auto_create_from_pipeline_id = p.id
        ) AS origem
      FROM
        modulo_crm.crm_pipeline p
      WHERE
        p.tenant_id = ${tenantId}::uuid
        AND p.id = ${id}::uuid
      FOR UPDATE
    `;

    if (!alvo) {
      return 'nao_encontrado';
    }

    if (alvo.padrao) {
      return 'padrao';
    }

    if (alvo.em_uso) {
      return 'em_uso';
    }

    if (alvo.origem) {
      return 'origem';
    }

    await tx.$executeRaw`
      DELETE FROM modulo_crm.crm_option
      WHERE
        tenant_id = ${tenantId}::uuid
        AND pipeline_id = ${id}::uuid
    `;

    await tx.$executeRaw`
      DELETE FROM modulo_crm.crm_pipeline
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `;

    return 'removido';
  });
}

/**
 * Etapas (status) de um funil, na ordem, dentro da transação e do mesmo lock.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} pipelineId
 * @returns {Promise<(StatusInicial & { ativo: boolean, position: number })[]>}
 */
async function buscarEtapasDoPipeline(tx, tenantId, pipelineId) {
  return tx.$queryRaw`
    SELECT
      key,
      label,
      color,
      category,
      is_active AS ativo,
      position,
      stale_days::int AS "staleDays",
      default_probability::int AS "probabilidadePadrao"
    FROM
      modulo_crm.crm_option
    WHERE
      tenant_id = ${tenantId}::uuid
      AND kind = 'status'
      AND pipeline_id = ${pipelineId}::uuid
    ORDER BY
      position,
      created_at,
      id
  `;
}

/**
 * Grava as etapas de um funil recém-criado, na ordem da lista.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} pipelineId
 * @param {StatusInicial[]} lista
 */
function inserirEtapas(tx, tenantId, pipelineId, lista) {
  return tx.$executeRaw`
    INSERT INTO
      modulo_crm.crm_option (
        tenant_id,
        kind,
        pipeline_id,
        key,
        label,
        color,
        category,
        stale_days,
        default_probability,
        position
      )
    SELECT
      ${tenantId}::uuid,
      'status',
      ${pipelineId}::uuid,
      o.key,
      o.label,
      o.color,
      o.category,
      o.stale_days,
      o.probabilidade,
      o.posicao - 1
    FROM
      unnest(
        ${lista.map((opcao) => opcao.key)}::VARCHAR[],
        ${lista.map((opcao) => opcao.label)}::VARCHAR[],
        ${lista.map((opcao) => opcao.color)}::VARCHAR[],
        ${lista.map((opcao) => opcao.category)}::VARCHAR[],
        ${lista.map((opcao) => opcao.staleDays ?? null)}::INT[],
        ${lista.map((opcao) => opcao.probabilidadePadrao ?? null)}::SMALLINT[]
      ) WITH ORDINALITY AS o (key, label, color, category, stale_days, probabilidade, posicao)
  `;
}

/**
 * @typedef {{
 *   nome: string, etapas: StatusInicial[], visivelOperador: boolean, entradaKey: string | null,
 *   automacao: { ativa: boolean, origemId: string | null, statusInicial: string | null, regraDoDono: string, donoId: string | null },
 * }} CopiaDePipeline
 */

/**
 * Duplica um funil respeitando o limite, sob o mesmo lock por tenant de criar e excluir. O service
 * decide o que a cópia leva (`montar`), com as etapas ativas do original, as chaves de etapa e os
 * nomes de funil já usados no tenant, lidos sob o lock.
 *
 * @param {string} tenantId
 * @param {string} origemId
 * @param {number} limite
 * @param {(contexto: { origem: Pipeline, etapas: (StatusInicial & { ativo: boolean })[], chavesEmUso: Set<string>, nomesEmUso: Set<string> }) => CopiaDePipeline} montar
 * @returns {Promise<{ pipeline: Pipeline } | { erro: 'nao_encontrado' | 'limite' }>}
 */
export function inserirCopiaDePipeline(tenantId, origemId, limite, montar) {
  return getTenantClient(tenantId, async (tx) => {
    await travarPipelines(tx, tenantId);

    const [origem] = await tx.$queryRaw`
      SELECT
        ${RETORNO_PIPELINE_SQL}
      FROM
        modulo_crm.crm_pipeline
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${origemId}::uuid
    `;

    if (!origem) {
      return { erro: 'nao_encontrado' };
    }

    const existentes = await tx.$queryRaw`
      SELECT
        name
      FROM
        modulo_crm.crm_pipeline
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    if (existentes.length >= limite) {
      return { erro: 'limite' };
    }

    const etapas = await buscarEtapasDoPipeline(tx, tenantId, origemId);
    const copia = montar({
      origem,
      etapas,
      chavesEmUso: await buscarChavesDeStatus(tx, tenantId),
      nomesEmUso: new Set(existentes.map((linha) => linha.name)),
    });
    const { automacao } = copia;

    const [criado] = await tx.$queryRaw`
      INSERT INTO
        modulo_crm.crm_pipeline (
          tenant_id,
          name,
          type,
          position,
          operator_visible,
          auto_create_enabled,
          auto_create_from_pipeline_id,
          auto_create_initial_status,
          auto_create_owner_rule,
          auto_create_owner_id,
          entrada_ativa,
          entrada_status_key
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${copia.nome},
          ${origem.tipo},
          ${existentes.length},
          ${copia.visivelOperador},
          ${automacao.ativa},
          ${automacao.origemId}::uuid,
          ${automacao.statusInicial},
          ${automacao.regraDoDono},
          ${automacao.donoId}::uuid,
          ${copia.entradaKey !== null},
          ${copia.entradaKey}
        )
      RETURNING
        ${RETORNO_PIPELINE_SQL}
    `;

    await inserirEtapas(tx, tenantId, criado.id, copia.etapas);

    return { pipeline: criado };
  });
}

/**
 * Liga a etapa Entrada: a primeira etapa do funil, aberta. Na primeira vez cria a etapa; depois de
 * desligada, reativa a mesma. Sob o lock por tenant.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome: string, cor: string, chaveDe: (usadas: Set<string>) => string }} etapa
 * @returns {Promise<Pipeline | undefined>} `undefined`: funil inexistente
 */
export function ligarEtapaEntrada(tenantId, id, { nome, cor, chaveDe }) {
  return getTenantClient(tenantId, async (tx) => {
    await travarPipelines(tx, tenantId);

    const [atual] = await tx.$queryRaw`
      SELECT
        entrada_status_key AS key
      FROM
        modulo_crm.crm_pipeline
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
      FOR UPDATE
    `;

    if (!atual) {
      return undefined;
    }

    const [{ primeira }] = await tx.$queryRaw`
      SELECT
        COALESCE(min(position), 1)::int - 1 AS primeira
      FROM
        modulo_crm.crm_option
      WHERE
        tenant_id = ${tenantId}::uuid
        AND kind = 'status'
        AND pipeline_id = ${id}::uuid
    `;
    let chave = atual.key;

    if (chave) {
      await tx.$executeRaw`
        UPDATE modulo_crm.crm_option
        SET
          is_active = TRUE,
          position = ${primeira}
        WHERE
          tenant_id = ${tenantId}::uuid
          AND kind = 'status'
          AND pipeline_id = ${id}::uuid
          AND key = ${chave}
      `;
    } else {
      chave = chaveDe(await buscarChavesDeStatus(tx, tenantId));

      await tx.$executeRaw`
        INSERT INTO
          modulo_crm.crm_option (tenant_id, kind, pipeline_id, key, label, color, category, position)
        VALUES
          (
            ${tenantId}::uuid,
            'status',
            ${id}::uuid,
            ${chave},
            ${nome},
            ${cor},
            'aberto',
            ${primeira}
          )
      `;
    }

    const [salvo] = await tx.$queryRaw`
      UPDATE modulo_crm.crm_pipeline
      SET
        entrada_ativa = TRUE,
        entrada_status_key = ${chave}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
      RETURNING
        ${RETORNO_PIPELINE_SQL}
    `;

    return salvo;
  });
}

/**
 * Desliga a etapa Entrada em dois tempos, para nenhuma oportunidade nova cair nela enquanto o
 * service esvazia a etapa: primeiro marca o funil (`desativarEtapa: false`); depois que a etapa
 * está vazia, desativa a etapa (`true`). A etapa continua gravada para religar.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ desativarEtapa: boolean }} opcoes
 * @returns {Promise<Pipeline | undefined>}
 */
export function desligarEtapaEntrada(tenantId, id, { desativarEtapa }) {
  return getTenantClient(tenantId, async (tx) => {
    const [salvo] = await tx.$queryRaw`
      UPDATE modulo_crm.crm_pipeline
      SET
        entrada_ativa = FALSE
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
      RETURNING
        ${RETORNO_PIPELINE_SQL}
    `;

    if (desativarEtapa && salvo?.entrada_key) {
      await tx.$executeRaw`
        UPDATE modulo_crm.crm_option
        SET
          is_active = FALSE
        WHERE
          tenant_id = ${tenantId}::uuid
          AND kind = 'status'
          AND pipeline_id = ${id}::uuid
          AND key = ${salvo.entrada_key}
      `;
    }

    return salvo;
  });
}

/**
 * A etapa Entrada do funil padrão ou de `pipelineId`, quando ligada: a chave onde nasce a
 * oportunidade vinda de bot, WhatsApp e API pública. `null` sem Entrada ligada.
 *
 * @param {string} tenantId
 * @param {string} [pipelineId]  sem ele, o funil padrão
 * @returns {Promise<string | null>}
 */
export async function buscarChaveDaEntrada(tenantId, pipelineId) {
  const [linha] = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        entrada_status_key AS key
      FROM
        modulo_crm.crm_pipeline
      WHERE
        tenant_id = ${tenantId}::uuid
        AND entrada_ativa
        AND id = COALESCE(${pipelineId ?? null}::uuid, ${pipelinePadraoSql(tenantId)})
    `,
  );

  return linha?.key ?? null;
}
