/**
 * @file ADAPTER: listas configuráveis (`modulo_crm.crm_option`, migration 0016 —
 * docs/produto/crm-pessoas-e-campos.md M3). Único lugar que lê ou grava opção de lista. SQL cru
 * via `$queryRaw`/`$executeRaw` tagged.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { COLUNA_DA_LISTA, TIPOS_LISTA } from '../constants.js';
import { pipelinePadraoSql } from './crm-pipelines.repository.js';

const FIRST_RESULT_INDEX = 0;

/**
 * ADAPTER: listas configuráveis (`modulo_crm.crm_option`, migration 0016 —
 * docs/produto/crm-pessoas-e-campos.md M3). Único lugar que lê ou grava opção de
 * lista. SQL cru via `$queryRaw`/`$executeRaw` tagged.
 *
 * @typedef {{
 *   id: string, kind: string, key: string, label: string, color: string | null,
 *   position: number, category: string | null, ativo: boolean,
 *   probabilidadePadrao: number | null,
 *   staleDays?: number | null,
 *   textoPublico?: string | null,
 * }} OpcaoLista
 */

/**
 * Colunas no formato da API. Texto fixo deste arquivo — único motivo pra
 * `Prisma.raw`. `probabilidadePadrao` só existe em status (FC1).
 */
const COLUNAS_OPCAO_SQL =
  'id, kind, key, label, color, position, category, is_active AS ativo, default_probability::int AS "probabilidadePadrao"';

const RETORNO_OPCAO_SQL = Prisma.raw(COLUNAS_OPCAO_SQL);

/**
 * Leitura dos status de um pipeline: o retorno de `RETORNO_OPCAO_SQL` mais os dias para
 * esfriar (`staleDays`, inteiro ou null). Separado porque as respostas de escrita não
 * trazem `staleDays`; o editor de funil lê tudo numa chamada pela listagem de pipelines.
 */
const RETORNO_ETAPA_SQL = Prisma.raw(
  `${COLUNAS_OPCAO_SQL}, stale_days::int AS "staleDays", public_status_text AS "textoPublico"`,
);

/**
 * Coluna do lead de uma lista com valor escalar. Só sai do mapa fechado
 * `COLUNA_DA_LISTA` — o texto do cliente nunca vira identificador SQL.
 *
 * @param {string} kind
 */
function colunaDoLead(kind) {
  const coluna = COLUNA_DA_LISTA[kind];

  if (!coluna) {
    throw new Error(`Lista sem coluna no lead: ${kind}`);
  }

  return Prisma.raw(`l.${coluna}`);
}

/**
 * Todas as opções do tenant (ativas e inativas), na ordem configurada. Status:
 * só os do pipeline padrão, a lista que `/crm/leads` oferece. Os dos outros
 * pipelines vêm de `buscarStatusDoPipeline`.
 *
 * @param {string} tenantId
 * @returns {Promise<OpcaoLista[]>}
 */
export function buscarOpcoesDoTenant(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${RETORNO_OPCAO_SQL}
      FROM
        modulo_crm.crm_option
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          pipeline_id IS NULL
          OR pipeline_id = ${pipelinePadraoSql(tenantId)}
        )
      ORDER BY
        kind,
        position,
        created_at,
        id
    `,
  );
}

/**
 * Os status de um pipeline (ativos e inativos), na ordem configurada.
 *
 * @param {string} tenantId
 * @param {string} pipelineId
 * @returns {Promise<OpcaoLista[]>}
 */
export function buscarStatusDoPipeline(tenantId, pipelineId) {
  return getTenantClient(tenantId, (tx) => statusDoPipeline(tx, tenantId, pipelineId));
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} pipelineId
 * @returns {Promise<OpcaoLista[]>}
 */
export function statusDoPipeline(tx, tenantId, pipelineId) {
  return tx.$queryRaw`
    SELECT
      ${RETORNO_ETAPA_SQL}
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
 * O tenant já tem algum lead? Decide o padrão semeado: tenant com lead
 * recebe as keys antigas (que os leads já usam); sem lead, as sugeridas.
 *
 * @param {string} tenantId
 * @returns {Promise<boolean>}
 */
export function tenantTemLeads(tenantId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        EXISTS (
          SELECT
            1
          FROM
            modulo_crm.leads
          WHERE
            tenant_id = ${tenantId}::uuid
        ) AS existe
    `.then((rows) => Boolean(rows[FIRST_RESULT_INDEX]?.existe)),
  );
}

/**
 * Tags já gravadas nos leads (texto exato) — o reconcile as transforma em
 * opções com a MESMA key, pra nenhum lead mudar.
 *
 * @param {string} tenantId
 * @returns {Promise<string[]>}
 */
export function buscarTagsDosLeads(tenantId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT DISTINCT
        tag
      FROM
        modulo_crm.leads l,
        unnest(l.tags) AS tag
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND tag IS NOT NULL
        AND tag <> ''
      ORDER BY
        tag
    `.then((rows) => rows.map((row) => row.tag)),
  );
}

/**
 * Insere as opções que ainda não existem (`ON CONFLICT DO NOTHING` em
 * `(tenant_id, kind, pipeline_id, key)`) — rodar de novo não muda nada, e opção
 * que o tenant já editou nunca é sobrescrita. Status sem `pipelineId` entra no
 * pipeline padrão. Status sem `probabilidadePadrao` recebe o padrão do trigger
 * da migration 0048.
 *
 * @param {string} tenantId
 * @param {string} kind
 * @param {{ key: string, label: string, color?: string | null, category?: string | null, staleDays?: number | null, probabilidadePadrao?: number | null, position: number }[]} opcoes
 * @param {string} [pipelineId]
 * @returns {Promise<OpcaoLista[]>} só as criadas agora
 */
export function inserirOpcoes(tenantId, kind, opcoes, pipelineId) {
  if (opcoes.length === 0) {
    return Promise.resolve([]);
  }

  const pipeline =
    kind === TIPOS_LISTA.STATUS
      ? (pipelineId ?? null) && Prisma.sql`${pipelineId}::uuid`
      : Prisma.sql`NULL::uuid`;

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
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
        ${kind},
        ${pipeline ?? pipelinePadraoSql(tenantId)},
        o.key,
        o.label,
        o.color,
        o.category,
        o.stale_days,
        o.probabilidade,
        o.position
      FROM
        unnest(
          ${opcoes.map((opcao) => opcao.key)}::VARCHAR[],
          ${opcoes.map((opcao) => opcao.label)}::VARCHAR[],
          ${opcoes.map((opcao) => opcao.color ?? null)}::VARCHAR[],
          ${opcoes.map((opcao) => opcao.category ?? null)}::VARCHAR[],
          ${opcoes.map((opcao) => opcao.staleDays ?? null)}::INT[],
          ${opcoes.map((opcao) => opcao.probabilidadePadrao ?? null)}::SMALLINT[],
          ${opcoes.map((opcao) => opcao.position)}::INT[]
        ) AS o (key, label, color, category, stale_days, probabilidade, position)
      ON CONFLICT (tenant_id, kind, pipeline_id, key) DO NOTHING
      RETURNING
        ${RETORNO_OPCAO_SQL}
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} kind
 * @param {string} [pipelineId]  status de outro pipeline; sem ele, o padrão
 * @returns {Promise<number>} posição depois da última opção da lista
 */
export function proximaPosicao(tenantId, kind, pipelineId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        COALESCE(max(position) + 1, 0)::int AS posicao
      FROM
        modulo_crm.crm_option
      WHERE
        tenant_id = ${tenantId}::uuid
        AND kind = ${kind}
        AND (
          pipeline_id IS NULL
          OR pipeline_id = COALESCE(${pipelineId ?? null}::uuid, ${pipelinePadraoSql(tenantId)})
        )
    `.then((rows) => rows[FIRST_RESULT_INDEX].posicao),
  );
}

/**
 * Label, cor, categoria e ativo de uma opção das listas que não são etapa. `undefined` não
 * muda; `color: null` limpa a cor (por isso a flag `mudaCor` em vez de COALESCE). `key` e
 * `kind` nunca mudam. Etapa (status) grava por `atualizarEtapas`: dias para esfriar e
 * probabilidade padrão só mudam por lá (S2-010).
 *
 * @param {string} tenantId
 * @param {string} opcaoId
 * @param {{ label?: string, color?: string | null, category?: string, ativo?: boolean }} mudancas
 * @returns {Promise<OpcaoLista | undefined>}
 */
export function atualizarOpcao(tenantId, opcaoId, { label, color, category, ativo }) {
  const mudaCor = color !== undefined;

  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      UPDATE modulo_crm.crm_option
      SET
        label = COALESCE(${label ?? null}, label),
        color = CASE
          WHEN ${mudaCor} THEN ${color ?? null}
          ELSE color
        END,
        category = COALESCE(${category ?? null}, category),
        is_active = COALESCE(${ativo ?? null}::boolean, is_active),
        updated_at = now()
      WHERE
        id = ${opcaoId}::uuid
        AND tenant_id = ${tenantId}::uuid
      RETURNING
        ${RETORNO_OPCAO_SQL}
    `.then((rows) => rows[FIRST_RESULT_INDEX]),
  );
}

/**
 * Grava etapas de um funil (S2-010) num UPDATE só. Por linha, campo `undefined` não muda a
 * coluna; `color: null` limpa a cor, `staleDays: null` desliga os dias e `textoPublico: null`
 * apaga o texto público (S3-D05). Probabilidade
 * ausente deixa o trigger da migration 0048 decidir quando a categoria muda. Sem
 * `pipelineId`, o funil padrão. As regras são de `etapa-parametros.service.js`.
 *
 * @param {string} tenantId
 * @param {{
 *   id: string, label?: string, color?: string | null, category?: string, ativo?: boolean,
 *   probabilidadePadrao?: number, staleDays?: number | null, textoPublico?: string | null,
 * }[]} linhas
 * @param {string} [pipelineId]
 * @returns {Promise<OpcaoLista[]>}
 */
export function atualizarEtapas(tenantId, linhas, pipelineId) {
  const coluna = (ler) => linhas.map((linha) => ler(linha) ?? null);

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      UPDATE modulo_crm.crm_option o
      SET
        label = COALESCE(v.novo_label, o.label),
        color = CASE
          WHEN v.muda_cor THEN v.nova_cor
          ELSE o.color
        END,
        category = COALESCE(v.nova_categoria, o.category),
        default_probability = COALESCE(v.nova_probabilidade, o.default_probability),
        stale_days = CASE
          WHEN v.muda_dias THEN v.novos_dias
          ELSE o.stale_days
        END,
        is_active = COALESCE(v.novo_ativo, o.is_active),
        public_status_text = CASE
          WHEN v.muda_texto THEN v.novo_texto
          ELSE o.public_status_text
        END,
        updated_at = now()
      FROM
        unnest(
          ${coluna((linha) => linha.id)}::UUID[],
          ${coluna((linha) => linha.label)}::VARCHAR[],
          ${linhas.map((linha) => linha.color !== undefined)}::BOOLEAN[],
          ${coluna((linha) => linha.color)}::VARCHAR[],
          ${coluna((linha) => linha.category)}::VARCHAR[],
          ${coluna((linha) => linha.ativo)}::BOOLEAN[],
          ${linhas.map((linha) => linha.staleDays !== undefined)}::BOOLEAN[],
          ${coluna((linha) => linha.staleDays)}::INT[],
          ${coluna((linha) => linha.probabilidadePadrao)}::SMALLINT[],
          ${linhas.map((linha) => linha.textoPublico !== undefined)}::BOOLEAN[],
          ${coluna((linha) => linha.textoPublico)}::VARCHAR[]
        ) AS v (
          alvo_id,
          novo_label,
          muda_cor,
          nova_cor,
          nova_categoria,
          novo_ativo,
          muda_dias,
          novos_dias,
          nova_probabilidade,
          muda_texto,
          novo_texto
        )
      WHERE
        o.id = v.alvo_id
        AND o.tenant_id = ${tenantId}::uuid
        AND o.kind = 'status'
        AND o.pipeline_id = COALESCE(${pipelineId ?? null}::uuid, ${pipelinePadraoSql(tenantId)})
      RETURNING
        ${RETORNO_OPCAO_SQL}
    `,
  );
}

/**
 * Nova ordem de uma lista: `position` = índice, num UPDATE só.
 *
 * @param {string} tenantId
 * @param {string} kind
 * @param {string[]} idsEmOrdem
 */
export function reordenarOpcoes(tenantId, kind, idsEmOrdem) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_crm.crm_option o
      SET
        position = nova.posicao - 1,
        updated_at = now()
      FROM
        unnest(${idsEmOrdem}::UUID[]) WITH ORDINALITY AS nova (id, posicao)
      WHERE
        o.id = nova.id
        AND o.tenant_id = ${tenantId}::uuid
        AND o.kind = ${kind}
    `,
  );
}

/**
 * Exclusão de verdade — o service só chama com zero leads usando a opção.
 *
 * @param {string} tenantId
 * @param {string} opcaoId
 * @returns {Promise<{ id: string } | undefined>}
 */
export function excluirOpcao(tenantId, opcaoId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      DELETE FROM modulo_crm.crm_option
      WHERE
        id = ${opcaoId}::uuid
        AND tenant_id = ${tenantId}::uuid
      RETURNING
        id
    `.then((rows) => rows[FIRST_RESULT_INDEX]),
  );
}

/**
 * Quantos leads usam cada key de uma lista (`tags`: cada lead conta uma
 * vez por tag); no tipo de atividade, quantas atividades (M6); em status e
 * motivo de perda, quantas oportunidades, inclusive as não principais. Lead da
 * lixeira conta: pode ser restaurado. Status conta só no pipeline dele, porque a
 * mesma key pode existir em outro.
 *
 * @param {string} tenantId
 * @param {string} kind
 * @param {string} [pipelineId]  status de outro pipeline; sem ele, o padrão
 * @returns {Promise<Map<string, number>>}
 */
export async function contarUsos(tenantId, kind, pipelineId) {
  if (kind === TIPOS_LISTA.STATUS || kind === TIPOS_LISTA.MOTIVO_PERDA) {
    const status = kind === TIPOS_LISTA.STATUS;
    const coluna = status ? Prisma.sql`d.status` : Prisma.sql`d.lost_reason`;
    const doPipeline = status
      ? Prisma.sql`d.pipeline_id = COALESCE(${pipelineId ?? null}::uuid, ${pipelinePadraoSql(tenantId)})`
      : Prisma.sql`true`;
    const usos = await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          ${coluna} AS key,
          count(*)::int AS usos
        FROM
          modulo_crm.crm_deal d
        WHERE
          d.tenant_id = ${tenantId}::uuid
          AND ${coluna} IS NOT NULL
          AND ${doPipeline}
        GROUP BY
          1
      `,
    );

    return new Map(usos.map((linha) => [linha.key, linha.usos]));
  }

  if (kind === TIPOS_LISTA.TIPO_ATIVIDADE) {
    const porTipo = await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          tipo AS key,
          count(*)::int AS usos
        FROM
          modulo_crm.crm_activity
        WHERE
          tenant_id = ${tenantId}::uuid
        GROUP BY
          tipo
      `,
    );

    return new Map(porTipo.map((linha) => [linha.key, linha.usos]));
  }

  if (!COLUNA_DA_LISTA[kind]) {
    return new Map();
  }

  const linhas = await getTenantClient(tenantId, (tx) =>
    kind === TIPOS_LISTA.TAG
      ? tx.$queryRaw`
        SELECT
          tag AS key,
          count(*)::int AS usos
        FROM
          modulo_crm.leads l,
          unnest(l.tags) AS tag
        WHERE
          l.tenant_id = ${tenantId}::uuid
        GROUP BY
          tag
      `
      : tx.$queryRaw`
        SELECT
          ${colunaDoLead(kind)} AS key,
          count(*)::int AS usos
        FROM
          modulo_crm.leads l
        WHERE
          l.tenant_id = ${tenantId}::uuid
          AND ${colunaDoLead(kind)} IS NOT NULL
        GROUP BY
          1
      `,
  );

  return new Map(linhas.map((linha) => [linha.key, linha.usos]));
}
