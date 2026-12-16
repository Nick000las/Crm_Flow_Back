/**
 * @file Leitura do custo mensal do atendimento (S2-H03): envios de template por categoria e uso de IA.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * REPOSITORY: só leitura, sempre por `getTenantClient` (RLS) e filtrando `tenant_id`.
 *
 * - Envio de template: `mensagens` de saída, `tipo = 'template'`, já enviadas à Meta e sem falha
 *   de entrega. A categoria vem de `templates_canal` (canal + nome + idioma gravados na
 *   mensagem); é a categoria que vale hoje (a Meta pode recategorizar). Template apagado ou sem
 *   par cai em `categoria = null`.
 * - `mensagens.created_at` é TIMESTAMP sem fuso, gravado em UTC.
 * - Os meses (`AAAA-MM`) são no fuso da empresa.
 */

/**
 * Envios de template por mês e categoria, de `desde` (mês `AAAA-MM`) em diante.
 *
 * @param {string} tenantId
 * @param {string} desde
 * @param {string} fuso
 * @returns {Promise<{ mes: string, categoria: string | null, quantidade: number }[]>}
 */
export function contarEnviosDeTemplate(tenantId, desde, fuso) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        to_char((m.created_at AT TIME ZONE 'UTC') AT TIME ZONE ${fuso}::text, 'YYYY-MM') AS mes,
        t.categoria,
        count(*)::int AS quantidade
      FROM
        modulo_atendimento.mensagens m
        LEFT JOIN modulo_atendimento.templates_canal t ON t.tenant_id = m.tenant_id
        AND t.canal_id = m.canal_id
        AND t.nome = m.conteudo_saida ->> 'nome'
        AND t.idioma = m.conteudo_saida ->> 'idioma'
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND m.direcao = 'saida'
        AND m.tipo = 'template'
        AND m.envio_estado = 'enviado'
        AND m.status_entrega <> 'falhou'
        AND m.created_at >= (((${desde}::text || '-01')::date)::timestamp AT TIME ZONE ${fuso}::text) AT TIME ZONE 'UTC'
      GROUP BY
        1,
        2
    `;

    return linhas.map((linha) => ({
      mes: linha.mes,
      categoria: linha.categoria,
      quantidade: linha.quantidade,
    }));
  });
}

/**
 * Uso de IA por mês e modelo, de `desde` (mês `AAAA-MM`) em diante. Total em texto (4 casas).
 *
 * @param {string} tenantId
 * @param {string} desde
 * @param {string} fuso
 * @returns {Promise<{ mes: string, modelo: string, unidade: string, quantidade: number,
 *   chamadas: number, total: string }[]>}
 */
export function usoDeIAPorMes(tenantId, desde, fuso) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        to_char(em AT TIME ZONE ${fuso}::text, 'YYYY-MM') AS mes,
        modelo,
        unidade,
        SUM(quantidade)::float8 AS quantidade,
        count(*)::int AS chamadas,
        SUM(custo_centavos)::text AS total
      FROM
        modulo_atendimento.uso_ia
      WHERE
        tenant_id = ${tenantId}::uuid
        AND em >= ((${desde}::text || '-01')::date)::timestamp AT TIME ZONE ${fuso}::text
      GROUP BY
        1,
        modelo,
        unidade
      ORDER BY
        1 DESC,
        SUM(custo_centavos) DESC,
        modelo,
        unidade
    `;

    return linhas.map((linha) => ({
      mes: linha.mes,
      modelo: linha.modelo,
      unidade: linha.unidade,
      quantidade: Number(linha.quantidade),
      chamadas: linha.chamadas,
      total: linha.total,
    }));
  });
}
