/**
 * @file Repositório de medição, limites e alertas de uso de IA por tenant.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';

/**
 * REPOSITORY: `modulo_atendimento.uso_ia`, `config_ia` e `aviso_ia` (migration
 * 0073).
 *
 * - O que é de um tenant passa por `getTenantClient` (RLS) e filtra `tenant_id`.
 * - O fuso da empresa, a gravação do teto pelo MASTER e a lista de todas as
 *   empresas cruzam tenants: usam o cliente admin.
 * - `NUMERIC` sai como texto (`::text`): a soma do mês é exata, e quem
 *   converte decide. Nada aqui guarda prompt nem resposta da IA.
 *
 * O mês (`AAAA-MM`) vira intervalo no fuso da empresa: `[1º dia 00:00, 1º dia
 * do mês seguinte 00:00)`, em `timestamptz`.
 *
 * @typedef {{
 *   modelo: string, unidade: string, quantidade: number, chamadas: number,
 *   tokensEntrada: number, tokensSaida: number, tokensCache: number, total: string,
 * }} UsoDoModelo
 * @typedef {{
 *   tenantId: string, nome: string, tetoCentavos: number | null, iaLigada: boolean, total: string,
 * }} UsoDaEmpresa
 */

const admin = () => getAdminClient();

/**
 * Fuso da empresa; `null` se ela não existe.
 *
 * @param {string} tenantId
 * @returns {Promise<string | null>}
 */
export async function buscarFusoDoTenant(tenantId) {
  const tenant = await admin().tenant.findUnique({
    where: { id: tenantId },
    select: { fusoHorario: true },
  });

  return tenant?.fusoHorario ?? null;
}

/**
 * Uma linha de uso, de uma chamada ao provedor.
 *
 * @param {string} tenantId
 * @param {{
 *   modulo: string, conversaId: string | null, modelo: string, unidade: string,
 *   quantidade: number, tokensEntrada: number, tokensSaida: number, tokensCache: number,
 *   custoCentavos: number, versaoPrecos: string, em: Date,
 * }} uso
 * @returns {Promise<string>}  o id da linha
 */
export function inserirUso(tenantId, uso) {
  const { modulo, conversaId, modelo, unidade, quantidade } = uso;
  const { tokensEntrada, tokensSaida, tokensCache } = uso;

  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.uso_ia (
          tenant_id,
          modulo,
          conversa_id,
          modelo,
          unidade,
          quantidade,
          tokens_entrada,
          tokens_saida,
          tokens_cache,
          custo_centavos,
          versao_precos,
          em
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${modulo},
          ${conversaId}::uuid,
          ${modelo},
          ${unidade},
          ${String(quantidade)}::numeric,
          ${tokensEntrada}::int,
          ${tokensSaida}::int,
          ${tokensCache}::int,
          ${String(uso.custoCentavos)}::numeric,
          ${uso.versaoPrecos},
          ${uso.em}::timestamptz
        )
      RETURNING
        id::text
    `;

    return /** @type {string} */ (linhas[0].id);
  });
}

/**
 * Soma do mês, em centavos (texto, 4 casas).
 *
 * @param {string} tenantId
 * @param {string} mes  `AAAA-MM`
 * @param {string} fuso
 * @returns {Promise<string>}
 */
export function somarDoMes(tenantId, mes, fuso) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        COALESCE(SUM(custo_centavos), 0)::text AS total
      FROM
        modulo_atendimento.uso_ia
      WHERE
        tenant_id = ${tenantId}::uuid
        AND em >= ((${mes}::text || '-01')::date)::timestamp AT TIME ZONE ${fuso}::text
        AND em < ((${mes}::text || '-01')::date + INTERVAL '1 month')::timestamp AT TIME ZONE ${fuso}::text
    `;

    return /** @type {string} */ (linhas[0].total);
  });
}

/**
 * Uso do mês por modelo, do que mais gastou para o que menos.
 *
 * @param {string} tenantId
 * @param {string} mes  `AAAA-MM`
 * @param {string} fuso
 * @returns {Promise<UsoDoModelo[]>}
 */
export function usoDoMesPorModelo(tenantId, mes, fuso) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        modelo,
        unidade,
        SUM(quantidade)::float8 AS quantidade,
        count(*)::int AS chamadas,
        SUM(tokens_entrada)::float8 AS tokens_entrada,
        SUM(tokens_saida)::float8 AS tokens_saida,
        SUM(tokens_cache)::float8 AS tokens_cache,
        SUM(custo_centavos)::text AS total
      FROM
        modulo_atendimento.uso_ia
      WHERE
        tenant_id = ${tenantId}::uuid
        AND em >= ((${mes}::text || '-01')::date)::timestamp AT TIME ZONE ${fuso}::text
        AND em < ((${mes}::text || '-01')::date + INTERVAL '1 month')::timestamp AT TIME ZONE ${fuso}::text
      GROUP BY
        modelo,
        unidade
      ORDER BY
        SUM(custo_centavos) DESC,
        modelo,
        unidade
    `;

    return linhas.map((linha) => ({
      modelo: linha.modelo,
      unidade: linha.unidade,
      quantidade: Number(linha.quantidade),
      chamadas: linha.chamadas,
      tokensEntrada: Number(linha.tokens_entrada),
      tokensSaida: Number(linha.tokens_saida),
      tokensCache: Number(linha.tokens_cache),
      total: linha.total,
    }));
  });
}

/**
 * Teto mensal da empresa, em centavos; `null` se não definido.
 *
 * @param {string} tenantId
 * @returns {Promise<number | null>}
 */
export function buscarTeto(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        teto_mensal_centavos AS teto
      FROM
        modulo_atendimento.config_ia
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    return linhas.length > 0 && linhas[0].teto !== null ? Number(linhas[0].teto) : null;
  });
}

/**
 * Grava o teto (quem grava é o MASTER, pelo cliente admin). `null` tira o teto.
 *
 * @param {string} tenantId
 * @param {number | null} tetoCentavos
 * @param {string | null} usuarioId  o MASTER que alterou
 */
export function gravarTeto(tenantId, tetoCentavos, usuarioId) {
  return admin().$executeRaw`
    INSERT INTO
      modulo_atendimento.config_ia (tenant_id, teto_mensal_centavos, atualizado_por)
    VALUES
      (${tenantId}::uuid, ${tetoCentavos}::int, ${usuarioId}::uuid)
    ON CONFLICT (tenant_id) DO UPDATE
    SET
      teto_mensal_centavos = EXCLUDED.teto_mensal_centavos,
      atualizado_por = EXCLUDED.atualizado_por,
      atualizado_em = CURRENT_TIMESTAMP
  `;
}

/**
 * Reserva o aviso do nível no mês: só passa a primeira vez (atômico, entre
 * instâncias só uma ganha).
 *
 * @param {string} tenantId
 * @param {string} mes  `AAAA-MM`
 * @param {number} nivel
 * @returns {Promise<boolean>}
 */
export function reservarAviso(tenantId, mes, nivel) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.aviso_ia (tenant_id, mes, nivel)
      VALUES
        (${tenantId}::uuid, ${mes}, ${nivel}::smallint)
      ON CONFLICT (tenant_id, mes, nivel) DO NOTHING
      RETURNING
        1 AS reservado
    `;

    return linhas.length > 0;
  });
}

/**
 * Desfaz a reserva (o aviso não saiu): a próxima chamada tenta de novo.
 *
 * @param {string} tenantId
 * @param {string} mes
 * @param {number} nivel
 */
export function liberarAviso(tenantId, mes, nivel) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      DELETE FROM modulo_atendimento.aviso_ia
      WHERE
        tenant_id = ${tenantId}::uuid
        AND mes = ${mes}
        AND nivel = ${nivel}::smallint
    `,
  );
}

/**
 * Todas as empresas com o módulo ativo, com o uso do mês pedido (ou o mês
 * atual de cada uma, no fuso dela, se `mes` é `null`), do maior para o menor.
 *
 * @param {string | null} mes  `AAAA-MM`
 * @returns {Promise<UsoDaEmpresa[]>}
 */
export async function listarUsoDasEmpresas(mes) {
  const linhas = await admin().$queryRaw`
    SELECT
      q.tenant_id,
      q.nome,
      q.teto,
      q.ia_ligada,
      q.total_num::text AS total
    FROM
      (
        SELECT
          t.id::text AS tenant_id,
          t.nome,
          c.teto_mensal_centavos AS teto,
          EXISTS (
            SELECT
              1
            FROM
              public.tenant_module_features f
            WHERE
              f.tenant_id = t.id
              AND f.feature_key = ${ATENDIMENTO_FEATURES.IA}
          ) AS ia_ligada,
          COALESCE(
            (
              SELECT
                SUM(u.custo_centavos)
              FROM
                modulo_atendimento.uso_ia u
              WHERE
                u.tenant_id = t.id
                AND u.em >= r.inicio
                AND u.em < r.fim
            ),
            0
          ) AS total_num
        FROM
          public.tenant_modules m
          JOIN public.tenants t ON t.id = m.tenant_id
          LEFT JOIN modulo_atendimento.config_ia c ON c.tenant_id = t.id
          CROSS JOIN LATERAL (
            SELECT
              COALESCE(
                ${mes}::text,
                to_char(CURRENT_TIMESTAMP AT TIME ZONE t.fuso_horario, 'YYYY-MM')
              ) AS mes
          ) ref
          CROSS JOIN LATERAL (
            SELECT
              ((ref.mes || '-01')::date)::timestamp AT TIME ZONE t.fuso_horario AS inicio,
              ((ref.mes || '-01')::date + INTERVAL '1 month')::timestamp AT TIME ZONE t.fuso_horario AS fim
          ) r
        WHERE
          m.module_key = ${MODULO_ATENDIMENTO}
          AND m.disabled_at IS NULL
          AND t.cancelado_em IS NULL
      ) q
    ORDER BY
      q.total_num DESC,
      q.nome,
      q.tenant_id
  `;

  return linhas.map((linha) => ({
    tenantId: linha.tenant_id,
    nome: linha.nome,
    tetoCentavos: linha.teto === null ? null : Number(linha.teto),
    iaLigada: Boolean(linha.ia_ligada),
    total: linha.total,
  }));
}
