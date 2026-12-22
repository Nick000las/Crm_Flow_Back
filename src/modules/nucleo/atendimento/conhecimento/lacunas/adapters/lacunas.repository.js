/**
 * @file ADAPTER: persistência das perguntas sem resposta (migration 0178, S2-C06): os grupos
 * (`lacunas_de_conhecimento`) e as ocorrências por rodada (`lacunas_de_conhecimento_ocorrencias`).
 * Toda função recebe a transação do tenant (RLS) e ainda filtra `tenant_id`.
 * @layer repository
 */

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Transacao
 * @typedef {{ id: string, termos: string[], total: number, situacao: string }} GrupoParaComparar
 * @typedef {{
 *   id: string, pergunta: string, total: number, situacao: string,
 *   primeiraEm: Date, ultimaEm: Date, reabertaEm: Date | null, decididaEm: Date | null,
 *   nosSeteDias: number, nosTrintaDias: number,
 * }} LinhaDaLacuna
 */

/**
 * A transação do tenant (RLS): tudo o que o service lê ou grava das lacunas passa por aqui.
 *
 * @template T
 * @param {string} tenantId
 * @param {(tx: Transacao) => Promise<T>} casoDeUso
 * @returns {Promise<T>}
 */
export function comTransacaoDasLacunas(tenantId, casoDeUso) {
  return getTenantClient(tenantId, casoDeUso);
}

/**
 * Uma execução por vez por tenant: a contagem de grupos e o encaixe da pergunta não correm.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 */
export async function travarLacunasDoTenant(tx, tenantId) {
  await tx.$queryRaw`
    SELECT
      pg_advisory_xact_lock(hashtextextended (${`lacunas:${tenantId}`}, 0))::TEXT AS travada
  `;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} rodadaId
 */
export async function ocorrenciaJaRegistrada(tx, tenantId, rodadaId) {
  const linhas = /** @type {{ id: string }[]} */ (
    await tx.$queryRaw`
      SELECT
        o.id::TEXT
      FROM
        modulo_atendimento.lacunas_de_conhecimento_ocorrencias o
      WHERE
        o.tenant_id = ${tenantId}::UUID
        AND o.rodada_id = ${rodadaId}::UUID
    `
  );

  return linhas.length > 0;
}

/**
 * Todos os grupos do tenant (no máximo o limite de grupos), só o que a comparação precisa.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<GrupoParaComparar[]>}
 */
export function gruposParaComparar(tx, tenantId) {
  return tx.$queryRaw`
    SELECT
      g.id::TEXT,
      g.termos,
      g.total,
      g.situacao
    FROM
      modulo_atendimento.lacunas_de_conhecimento g
    WHERE
      g.tenant_id = ${tenantId}::UUID
    ORDER BY
      g.created_at
  `;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {{ pergunta: string, termos: string[], agora: Date }} grupo
 * @returns {Promise<string>}  o id do grupo
 */
export async function inserirGrupo(tx, tenantId, { pergunta, termos, agora }) {
  const [linha] = /** @type {{ id: string }[]} */ (
    await tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.lacunas_de_conhecimento (tenant_id, pergunta, termos, primeira_em, ultima_em)
      VALUES
        (${tenantId}::UUID, ${pergunta}, ${termos}::TEXT[], ${agora}, ${agora})
      RETURNING
        id::TEXT
    `
  );

  return linha.id;
}

/**
 * Mais uma ocorrência no grupo. Grupo resolvido que volta a aparecer reabre (a resposta dada
 * não bastou); o ignorado nunca chega aqui.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} id
 * @param {Date} agora
 */
export async function somarNoGrupo(tx, tenantId, id, agora) {
  await tx.$executeRaw`
    UPDATE modulo_atendimento.lacunas_de_conhecimento
    SET
      total = total + 1,
      primeira_em = LEAST(primeira_em, ${agora}),
      ultima_em = GREATEST(ultima_em, ${agora}),
      reaberta_em = CASE
        WHEN situacao = 'resolvida' THEN ${agora}::TIMESTAMPTZ
        ELSE reaberta_em
      END,
      situacao = 'aberta',
      decidida_por = NULL,
      decidida_em = NULL
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id = ${id}::UUID
  `;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {{ lacunaId: string, rodadaId: string, sinal: string, agora: Date }} ocorrencia
 */
export async function inserirOcorrencia(tx, tenantId, { lacunaId, rodadaId, sinal, agora }) {
  await tx.$executeRaw`
    INSERT INTO
      modulo_atendimento.lacunas_de_conhecimento_ocorrencias (tenant_id, lacuna_id, rodada_id, sinal, ocorreu_em)
    VALUES
      (${tenantId}::UUID, ${lacunaId}::UUID, ${rodadaId}::UUID, ${sinal}, ${agora})
  `;
}

/**
 * Guarda no máximo `limite` ocorrências no grupo: a mais antiga sai (o `total` do grupo segue).
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} lacunaId
 * @param {number} limite
 */
export async function aparaOcorrencias(tx, tenantId, lacunaId, limite) {
  await tx.$executeRaw`
    DELETE FROM modulo_atendimento.lacunas_de_conhecimento_ocorrencias
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id IN (
        SELECT
          o.id
        FROM
          modulo_atendimento.lacunas_de_conhecimento_ocorrencias o
        WHERE
          o.tenant_id = ${tenantId}::UUID
          AND o.lacuna_id = ${lacunaId}::UUID
        ORDER BY
          o.ocorreu_em DESC,
          o.id
        OFFSET
          ${limite}
      )
  `;
}

/**
 * A lista do dono: a mais frequente nos últimos 30 dias primeiro; empate, o total e a última vez.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {{ situacao: string, agora: Date, limite: number, diasCurtos: number, diasLongos: number }} filtro
 * @returns {Promise<LinhaDaLacuna[]>}
 */
export function selecionarLacunas(
  tx,
  tenantId,
  { situacao, agora, limite, diasCurtos, diasLongos },
) {
  return tx.$queryRaw`
    SELECT
      g.id::TEXT,
      g.pergunta,
      g.total,
      g.situacao,
      g.primeira_em AS "primeiraEm",
      g.ultima_em AS "ultimaEm",
      g.reaberta_em AS "reabertaEm",
      g.decidida_em AS "decididaEm",
      (
        SELECT
          count(*)::INT
        FROM
          modulo_atendimento.lacunas_de_conhecimento_ocorrencias o
        WHERE
          o.tenant_id = g.tenant_id
          AND o.lacuna_id = g.id
          AND o.ocorreu_em >= ${agora}::TIMESTAMPTZ - make_interval(days => ${diasCurtos}::INT)
      ) AS "nosSeteDias",
      (
        SELECT
          count(*)::INT
        FROM
          modulo_atendimento.lacunas_de_conhecimento_ocorrencias o
        WHERE
          o.tenant_id = g.tenant_id
          AND o.lacuna_id = g.id
          AND o.ocorreu_em >= ${agora}::TIMESTAMPTZ - make_interval(days => ${diasLongos}::INT)
      ) AS "nosTrintaDias"
    FROM
      modulo_atendimento.lacunas_de_conhecimento g
    WHERE
      g.tenant_id = ${tenantId}::UUID
      AND g.situacao = ${situacao}
    ORDER BY
      "nosTrintaDias" DESC,
      g.total DESC,
      g.ultima_em DESC,
      g.id
    LIMIT
      ${limite}
  `;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<{ situacao: string, quantos: number }[]>}
 */
export function contarPorSituacao(tx, tenantId) {
  return tx.$queryRaw`
    SELECT
      g.situacao,
      count(*)::INT AS quantos
    FROM
      modulo_atendimento.lacunas_de_conhecimento g
    WHERE
      g.tenant_id = ${tenantId}::UUID
    GROUP BY
      g.situacao
  `;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} id
 * @param {{ situacao: string, usuarioId: string | null, agora: Date }} decisao
 * @returns {Promise<boolean>}  `false` se o grupo não existe neste tenant
 */
export async function decidirGrupo(tx, tenantId, id, { situacao, usuarioId, agora }) {
  const linhas = await tx.$executeRaw`
    UPDATE modulo_atendimento.lacunas_de_conhecimento
    SET
      situacao = ${situacao},
      decidida_por = CASE
        WHEN ${situacao} = 'aberta' THEN NULL
        ELSE ${usuarioId}::UUID
      END,
      decidida_em = CASE
        WHEN ${situacao} = 'aberta' THEN NULL
        ELSE ${agora}::TIMESTAMPTZ
      END
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id = ${id}::UUID
  `;

  return linhas > 0;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function existeGrupo(tx, tenantId, id) {
  const linhas = /** @type {{ id: string }[]} */ (
    await tx.$queryRaw`
      SELECT
        g.id::TEXT
      FROM
        modulo_atendimento.lacunas_de_conhecimento g
      WHERE
        g.tenant_id = ${tenantId}::UUID
        AND g.id = ${id}::UUID
    `
  );

  return linhas.length > 0;
}

/**
 * Retenção do tenant: apaga as ocorrências e os grupos sem nova ocorrência desde `corte`.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {Date} corte
 * @returns {Promise<{ grupos: number, ocorrencias: number }>}
 */
export async function apagarVencidas(tx, tenantId, corte) {
  const ocorrencias = await tx.$executeRaw`
    DELETE FROM modulo_atendimento.lacunas_de_conhecimento_ocorrencias
    WHERE
      tenant_id = ${tenantId}::UUID
      AND ocorreu_em < ${corte}
  `;
  const grupos = await tx.$executeRaw`
    DELETE FROM modulo_atendimento.lacunas_de_conhecimento
    WHERE
      tenant_id = ${tenantId}::UUID
      AND ultima_em < ${corte}
  `;

  return { grupos, ocorrencias };
}
