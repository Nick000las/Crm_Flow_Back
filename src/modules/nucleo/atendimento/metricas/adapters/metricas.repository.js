/**
 * @file Repositório dos números do atendimento (S2-H01 e S2-H02): consultas agregadas das conversas
 * abertas no período. Tudo passa por `getTenantClient` (RLS) e filtra `tenant_id`; só o fuso da
 * empresa vem do cliente administrativo.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { JANELA_DE_INFLUENCIA_DIAS, LIMITES_DAS_METRICAS } from '../constants.js';

/**
 * REPOSITORY: leitura agregada, sem texto de conversa, nome nem telefone.
 *
 * - O período é de DIAS no fuso da empresa (`de` e `ate` inclusive). O banco o converte em
 *   `[ini, fim)` como `TIMESTAMP` UTC (a convenção das colunas sem fuso), então a faixa compara
 *   direto com o índice (`idx_atendimento_conversas_periodo` e
 *   `idx_atendimento_mensagens_entrada_periodo`, migration 0187).
 * - A base de tudo é a COORTE: as conversas abertas no período (e no canal, se pedido). Resolução,
 *   transbordo, leads e oportunidades são o que aconteceu com ESSAS conversas.
 * - Quem é "pessoa" da mensagem de saída: `usuario_id` nulo é o bot (IA e automação); preenchido, um
 *   atendente (a mesma regra do evento `mensagem.enviada`).
 *
 * @typedef {{ de: string, ate: string, fuso: string, canalId: string | null }} Janela
 */

/** Fuso da empresa; `null` se ela não existe. @param {string} tenantId */
export async function buscarFusoDoTenant(tenantId) {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { fusoHorario: true },
  });

  return tenant?.fusoHorario ?? null;
}

/** Hoje (`AAAA-MM-DD`) no fuso informado. @param {string} fuso */
export async function hojeNoFuso(fuso) {
  const linhas = await getAdminClient().$queryRaw`
    SELECT
      to_char((now() AT TIME ZONE ${fuso}::text)::date, 'YYYY-MM-DD') AS hoje
  `;

  return linhas[0].hoje;
}

/** O canal existe nesta empresa? @param {string} tenantId @param {string} canalId */
export function canalExiste(tenantId, canalId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        1 AS ok
      FROM
        modulo_atendimento.canais
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${canalId}::uuid
    `;

    return linhas.length > 0;
  });
}

/**
 * O negócio `d` é de funil de vendas, como no forecast do CRM: ganhar uma venda cria um card no
 * Pós-venda, que não é outra oportunidade nem outro negócio ganho.
 */
const NEGOCIO_DE_VENDA = Prisma.sql`
  EXISTS (
    SELECT
      1
    FROM
      modulo_crm.crm_pipeline p
    WHERE
      p.tenant_id = d.tenant_id
      AND p.id = d.pipeline_id
      AND p.type = 'sales'
  )
`;

/** `[ini, fim)` do período, em `TIMESTAMP` UTC. @param {Janela} janela */
const faixa = ({ de, ate, fuso }) => Prisma.sql`
  janela AS (
    SELECT
      ((${de}::date)::timestamp AT TIME ZONE ${fuso}::text) AT TIME ZONE 'UTC' AS ini,
      ((${ate}::date + 1)::timestamp AT TIME ZONE ${fuso}::text) AT TIME ZONE 'UTC' AS fim
  )
`;

/** Conversas abertas no período. @param {string} tenantId @param {Janela} janela */
const coorte = (tenantId, janela) => Prisma.sql`
  ${faixa(janela)},
  coorte AS (
    SELECT c.id, c.canal_id, c.lead_id, c.status, c.created_at
    FROM modulo_atendimento.conversas c, janela j
    WHERE c.tenant_id = ${tenantId}::uuid
      AND c.created_at >= j.ini
      AND c.created_at < j.fim
      ${janela.canalId ? Prisma.sql`AND c.canal_id = ${janela.canalId}::uuid` : Prisma.empty}
  )
`;

/** O horário local (sem fuso) de uma coluna `TIMESTAMP` UTC. @param {string} fuso @param {Prisma.Sql} coluna */
const local = (fuso, coluna) =>
  Prisma.sql`((${coluna} AT TIME ZONE 'UTC') AT TIME ZONE ${fuso}::text)`;

/**
 * Totais e por canal: resolução, transbordo e tempos. Uma linha com `canal_id` nulo e `total = true`
 * (o geral) e uma por canal.
 *
 * @param {string} tenantId
 * @param {Janela} janela
 */
export function lerResumoDasConversas(tenantId, janela) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH
        ${coorte(tenantId, janela)},
        medida AS (
          SELECT
            k.id,
            k.canal_id,
            k.status,
            k.created_at,
            e.primeira_entrada,
            e.ultima,
            COALESCE(e.humano_falou, FALSE) AS humano_falou,
            COALESCE(e.bot_falou, FALSE) AS bot_falou,
            r.qualquer,
            r.humana,
            EXISTS (
              SELECT
                1
              FROM
                modulo_atendimento.transbordos t
              WHERE
                t.tenant_id = ${tenantId}::uuid
                AND t.conversa_id = k.id
            ) AS transbordou
          FROM
            coorte k
            CROSS JOIN LATERAL (
              SELECT
                min(m.created_at) FILTER (
                  WHERE
                    m.direcao = 'entrada'
                ) AS primeira_entrada,
                max(m.created_at) AS ultima,
                bool_or(
                  m.direcao = 'saida'
                  AND m.usuario_id IS NOT NULL
                ) AS humano_falou,
                bool_or(
                  m.direcao = 'saida'
                  AND m.usuario_id IS NULL
                ) AS bot_falou
              FROM
                modulo_atendimento.mensagens m
              WHERE
                m.tenant_id = ${tenantId}::uuid
                AND m.conversa_id = k.id
            ) e
            CROSS JOIN LATERAL (
              SELECT
                min(m.created_at) AS qualquer,
                min(m.created_at) FILTER (
                  WHERE
                    m.usuario_id IS NOT NULL
                ) AS humana
              FROM
                modulo_atendimento.mensagens m
              WHERE
                m.tenant_id = ${tenantId}::uuid
                AND m.conversa_id = k.id
                AND m.direcao = 'saida'
                AND m.created_at >= e.primeira_entrada
            ) r
        )
      SELECT
        (GROUPING(canal_id) = 1) AS total,
        canal_id::text AS canal_id,
        count(*)::int AS conversas,
        count(*) FILTER (
          WHERE
            status = 'resolvida'
        )::int AS resolvidas,
        count(*) FILTER (
          WHERE
            status = 'resolvida'
            AND NOT transbordou
            AND NOT humano_falou
            AND bot_falou
        )::int AS resolvidas_pelo_bot,
        count(*) FILTER (
          WHERE
            transbordou
        )::int AS com_transbordo,
        count(*) FILTER (
          WHERE
            qualquer IS NOT NULL
        )::int AS resposta_amostra,
        (
          percentile_cont(0.5) WITHIN GROUP (
            ORDER BY
              extract(
                epoch
                FROM
                  (qualquer - primeira_entrada)
              )::float8
          ) FILTER (
            WHERE
              qualquer IS NOT NULL
          )
        )::float8 AS resposta_mediana,
        (
          avg(
            extract(
              epoch
              FROM
                (qualquer - primeira_entrada)
            )
          ) FILTER (
            WHERE
              qualquer IS NOT NULL
          )
        )::float8 AS resposta_media,
        count(*) FILTER (
          WHERE
            humana IS NOT NULL
        )::int AS humana_amostra,
        (
          percentile_cont(0.5) WITHIN GROUP (
            ORDER BY
              extract(
                epoch
                FROM
                  (humana - primeira_entrada)
              )::float8
          ) FILTER (
            WHERE
              humana IS NOT NULL
          )
        )::float8 AS humana_mediana,
        (
          avg(
            extract(
              epoch
              FROM
                (humana - primeira_entrada)
            )
          ) FILTER (
            WHERE
              humana IS NOT NULL
          )
        )::float8 AS humana_media,
        count(*) FILTER (
          WHERE
            status = 'resolvida'
            AND primeira_entrada IS NOT NULL
        )::int AS resolucao_amostra,
        (
          percentile_cont(0.5) WITHIN GROUP (
            ORDER BY
              extract(
                epoch
                FROM
                  (ultima - primeira_entrada)
              )::float8
          ) FILTER (
            WHERE
              status = 'resolvida'
              AND primeira_entrada IS NOT NULL
          )
        )::float8 AS resolucao_mediana,
        (
          avg(
            extract(
              epoch
              FROM
                (ultima - primeira_entrada)
            )
          ) FILTER (
            WHERE
              status = 'resolvida'
              AND primeira_entrada IS NOT NULL
          )
        )::float8 AS resolucao_media
      FROM
        medida
      GROUP BY
        GROUPING SETS ((), (canal_id))
    `;

    return linhas;
  });
}

/**
 * Motivos do transbordo das conversas do período, do mais frequente ao menos.
 *
 * @param {string} tenantId
 * @param {Janela} janela
 */
export function lerMotivosDoTransbordo(tenantId, janela) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      WITH
        ${coorte(tenantId, janela)}
      SELECT
        t.motivo,
        t.gatilho,
        count(DISTINCT t.conversa_id)::int AS conversas
      FROM
        coorte k
        JOIN modulo_atendimento.transbordos t ON t.tenant_id = ${tenantId}::uuid
        AND t.conversa_id = k.id
      GROUP BY
        t.motivo,
        t.gatilho
      ORDER BY
        count(DISTINCT t.conversa_id) DESC,
        t.motivo,
        t.gatilho
      LIMIT
        ${LIMITES_DAS_METRICAS.MOTIVOS_MAXIMOS}
    `,
  );
}

/**
 * Pessoas novas no CRM e oportunidades criadas no período, entre as conversas do período.
 *
 * @param {string} tenantId
 * @param {Janela} janela
 */
export function lerGeradosNoCrm(tenantId, janela) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH
        ${coorte(tenantId, janela)}
      SELECT
        (
          SELECT
            count(DISTINCT l.id)::int
          FROM
            coorte k
            JOIN modulo_crm.leads l ON l.tenant_id = ${tenantId}::uuid
            AND l.id = k.lead_id
            CROSS JOIN janela j
          WHERE
            l.deleted_at IS NULL
            AND l.created_at >= j.ini
            AND l.created_at < j.fim
        ) AS leads,
        (
          SELECT
            count(DISTINCT d.id)::int
          FROM
            coorte k
            JOIN modulo_crm.crm_deal d ON d.tenant_id = ${tenantId}::uuid
            AND d.lead_id = k.lead_id
            CROSS JOIN janela j
          WHERE
            d.deleted_at IS NULL
            AND ${NEGOCIO_DE_VENDA}
            AND d.created_at >= j.ini
            AND d.created_at < j.fim
        ) AS oportunidades,
        (
          SELECT
            count(DISTINCT d.id)::int
          FROM
            coorte k
            JOIN modulo_crm.crm_deal d ON d.tenant_id = ${tenantId}::uuid
            AND d.lead_id = k.lead_id
            CROSS JOIN janela j
          WHERE
            d.deleted_at IS NULL
            AND ${NEGOCIO_DE_VENDA}
            AND d.created_at >= j.ini
            AND d.created_at < j.fim
            AND d.status_category = 'ganho'
        ) AS ganhas
    `;

    return linhas[0];
  });
}

/**
 * Receita influenciada (MET-07): os negócios ganhos no período em que o bot (`tipo_envio = 'ia'`,
 * não falhada) falou com a pessoa nos 30 dias até o ganho (as duas pontas contam). Um negócio conta
 * uma vez, por mais conversas que a pessoa tenha. Com canal, a mensagem do bot tem que ser dele.
 *
 * @param {string} tenantId
 * @param {Janela} janela
 */
export function lerReceitaInfluenciada(tenantId, janela) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH
        ${faixa(janela)}
      SELECT
        COALESCE(sum(d.amount), 0)::float8 AS valor,
        count(*)::int AS negocios,
        count(*) FILTER (
          WHERE
            d.amount IS NULL
        )::int AS sem_valor
      FROM
        modulo_crm.crm_deal d,
        janela j
      WHERE
        d.tenant_id = ${tenantId}::uuid
        AND d.deleted_at IS NULL
        AND ${NEGOCIO_DE_VENDA}
        AND d.won_at >= j.ini
        AND d.won_at < j.fim
        AND EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.conversas c
            JOIN modulo_atendimento.mensagens m ON m.tenant_id = c.tenant_id
            AND m.conversa_id = c.id
          WHERE
            c.tenant_id = ${tenantId}::uuid
            AND c.lead_id = d.lead_id
            AND m.direcao = 'saida'
            AND m.tipo_envio = 'ia'
            AND m.status_entrega IS DISTINCT FROM 'falhou'
            AND m.created_at <= d.won_at
            AND m.created_at >= d.won_at - make_interval(days => ${JANELA_DE_INFLUENCIA_DIAS}::int) ${janela.canalId ? Prisma.sql`AND m.canal_id = ${janela.canalId}::uuid` : Prisma.empty}
        )
    `;

    return linhas[0];
  });
}

/**
 * Funil da conversa (MET-13), sobre as conversas abertas no período. Cada etapa exige a anterior:
 * qualificada = a pessoa tem oportunidade não excluída (de qualquer data); agendada ou orçada = o
 * BOT registrou agendamento ou orçamento na conversa (o que a equipe fez à mão não aparece); ganha =
 * a pessoa ganhou um negócio depois do início da conversa.
 *
 * @param {string} tenantId
 * @param {Janela} janela
 */
export function lerFunilDasConversas(tenantId, janela) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH
        ${coorte(tenantId, janela)},
        passos AS (
          SELECT
            EXISTS (
              SELECT
                1
              FROM
                modulo_crm.crm_deal d
              WHERE
                d.tenant_id = ${tenantId}::uuid
                AND d.lead_id = k.lead_id
                AND d.deleted_at IS NULL
                AND ${NEGOCIO_DE_VENDA}
            ) AS qualificada,
            EXISTS (
              SELECT
                1
              FROM
                modulo_atendimento.agendamentos_do_bot a
              WHERE
                a.tenant_id = ${tenantId}::uuid
                AND a.conversa_id = k.id
            )
            OR EXISTS (
              SELECT
                1
              FROM
                modulo_atendimento.orcamentos_do_bot o
              WHERE
                o.tenant_id = ${tenantId}::uuid
                AND o.conversa_id = k.id
            ) AS agendada,
            EXISTS (
              SELECT
                1
              FROM
                modulo_crm.crm_deal d
              WHERE
                d.tenant_id = ${tenantId}::uuid
                AND d.lead_id = k.lead_id
                AND d.deleted_at IS NULL
                AND ${NEGOCIO_DE_VENDA}
                AND d.won_at >= k.created_at
            ) AS ganha
          FROM
            coorte k
        )
      SELECT
        count(*)::int AS iniciada,
        count(*) FILTER (
          WHERE
            qualificada
        )::int AS qualificada,
        count(*) FILTER (
          WHERE
            qualificada
            AND agendada
        )::int AS agendada_ou_orcada,
        count(*) FILTER (
          WHERE
            qualificada
            AND agendada
            AND ganha
        )::int AS ganha
      FROM
        passos
    `;

    return linhas[0];
  });
}

/**
 * Conversas abertas por dia e por hora (no fuso da empresa). `tipo` é `dia` ou `hora`.
 *
 * @param {string} tenantId
 * @param {Janela} janela
 */
export function lerConversasPorDiaEHora(tenantId, janela) {
  const quando = local(janela.fuso, Prisma.sql`k.created_at`);

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      WITH
        ${coorte(tenantId, janela)}
      SELECT
        CASE
          WHEN GROUPING(x.dia) = 0 THEN 'dia'
          ELSE 'hora'
        END AS tipo,
        to_char(x.dia, 'YYYY-MM-DD') AS data,
        x.hora,
        count(*)::int AS total
      FROM
        (
          SELECT
            ${quando}::date AS dia,
            extract(
              HOUR
              FROM
                ${quando}
            )::int AS hora
          FROM
            coorte k
        ) x
      GROUP BY
        GROUPING SETS ((x.dia), (x.hora))
    `,
  );
}

/**
 * Mensagens do cliente por dia e por hora no período (no fuso da empresa), no canal se pedido.
 *
 * @param {string} tenantId
 * @param {Janela} janela
 */
export function lerMensagensRecebidasPorDiaEHora(tenantId, janela) {
  const quando = local(janela.fuso, Prisma.sql`m.created_at`);

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      WITH
        ${faixa(janela)}
      SELECT
        CASE
          WHEN GROUPING(x.dia) = 0 THEN 'dia'
          ELSE 'hora'
        END AS tipo,
        to_char(x.dia, 'YYYY-MM-DD') AS data,
        x.hora,
        count(*)::int AS total
      FROM
        (
          SELECT
            ${quando}::date AS dia,
            extract(
              HOUR
              FROM
                ${quando}
            )::int AS hora
          FROM
            modulo_atendimento.mensagens m,
            janela j
          WHERE
            m.tenant_id = ${tenantId}::uuid
            AND m.direcao = 'entrada'
            AND m.created_at >= j.ini
            AND m.created_at < j.fim ${janela.canalId ? Prisma.sql`AND m.canal_id = ${janela.canalId}::uuid` : Prisma.empty}
        ) x
      GROUP BY
        GROUPING SETS ((x.dia), (x.hora))
    `,
  );
}

/**
 * Nome dos canais pedidos.
 *
 * @param {string} tenantId
 * @param {string[]} canalIds
 * @returns {Promise<{ id: string, nome: string }[]>}
 */
export function lerNomesDosCanais(tenantId, canalIds) {
  if (canalIds.length === 0) {
    return Promise.resolve([]);
  }

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text AS id,
        nome
      FROM
        modulo_atendimento.canais
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ANY (${canalIds}::UUID[])
    `,
  );
}
