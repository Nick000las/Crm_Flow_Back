/**
 * @file Persistência da conciliação (M7.2): linhas de extrato importadas, a situação de cada uma
 * (pendente, conciliada ou ignorada), as sugestões de par e a ligação com a baixa.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { LIMITES } from '../constants.js';
import { violouUnicidade } from './cadastros.repository.js';

/** @param {unknown} valor */
const numero = (valor) => (valor === null || valor === undefined ? null : Number(valor));

/**
 * A situação sai da linha e da baixa ligada: baixa estornada devolve a linha às pendentes.
 *
 * @type {import('@prisma/client').Prisma.Sql}
 */
const BASE = Prisma.sql`
  SELECT
    x.id,
    x.conta_id,
    to_char(x.data, 'YYYY-MM-DD') AS data,
    x.descricao,
    x.valor_centavos,
    x.arquivo_nome,
    x.tentativas,
    x.ignorada_em,
    x.created_at,
    CASE
      WHEN x.ignorada_em IS NOT NULL THEN 'ignorada'
      WHEN b.id IS NOT NULL
      AND b.estornada_em IS NULL THEN 'conciliada'
      ELSE 'pendente'
    END AS situacao,
    CASE
      WHEN b.estornada_em IS NULL THEN b.id
    END AS baixa_id
  FROM
    modulo_financeiro.fin_extrato_linha x
    LEFT JOIN modulo_financeiro.fin_baixa b ON b.tenant_id = x.tenant_id
    AND b.id = x.baixa_id
`;

/** @param {Record<string, any>} linha */
function linhaDoExtrato(linha) {
  return {
    id: linha.id,
    contaId: linha.conta_id,
    data: linha.data,
    descricao: linha.descricao,
    valorCentavos: numero(linha.valor_centavos),
    situacao: linha.situacao,
    baixaId: linha.baixa_id,
    arquivoNome: linha.arquivo_nome,
    tentativas: linha.tentativas,
    ignoradaEm: linha.ignorada_em,
    criadoEm: linha.created_at,
  };
}

/** @typedef {ReturnType<typeof linhaDoExtrato>} LinhaDoExtrato */

/**
 * Grava as linhas novas; a chave repetida na conta (reimportação, extratos que se sobrepõem) é
 * pulada. Devolve quantas entraram.
 *
 * @param {string} tenantId
 * @param {{ contaId: string, arquivoNome?: string, criadoPor: string,
 *   linhas: { data: string, descricao: string, valorCentavos: number, idExterno: string }[] }} dados
 * @returns {Promise<number>}
 */
export function importarLinhas(tenantId, { contaId, arquivoNome, criadoPor, linhas }) {
  return getTenantClient(tenantId, async (tx) => {
    const entraram = await tx.$queryRaw`
      INSERT INTO
        modulo_financeiro.fin_extrato_linha (
          tenant_id,
          conta_id,
          data,
          descricao,
          valor_centavos,
          id_externo,
          arquivo_nome,
          criado_por
        )
      SELECT
        ${tenantId}::uuid,
        ${contaId}::uuid,
        t.dia::date,
        t.texto,
        t.centavos::bigint,
        t.chave,
        ${arquivoNome ?? null},
        ${criadoPor}::uuid
      FROM
        unnest(${linhas.map((linha) => linha.data)}::TEXT[], ${linhas.map((linha) => linha.descricao)}::TEXT[], ${linhas.map((linha) => String(linha.valorCentavos))}::TEXT[], ${linhas.map((linha) => linha.idExterno)}::TEXT[]) AS t (dia, texto, centavos, chave)
      ON CONFLICT (tenant_id, conta_id, id_externo) DO NOTHING
      RETURNING
        id
    `;

    return entraram.length;
  });
}

/**
 * @param {string} tenantId
 * @param {{ contaId?: string, situacao: string, page: number, perPage: number }} filtro
 *   `situacao`: pendente, conciliada, ignorada ou todas
 */
export function listarLinhas(tenantId, { contaId, situacao, page, perPage }) {
  return getTenantClient(tenantId, async (tx) => {
    const conta = contaId ?? null;
    const alvo = situacao === 'todas' ? null : situacao;
    const linhas = await tx.$queryRaw`
      SELECT
        linha.*,
        count(*) OVER () AS total
      FROM
        (
          ${BASE}
          WHERE
            x.tenant_id = ${tenantId}::uuid
            AND (
              ${conta}::uuid IS NULL
              OR x.conta_id = ${conta}::uuid
            )
        ) AS linha
      WHERE
        ${alvo}::text IS NULL
        OR linha.situacao = ${alvo}
      ORDER BY
        linha.data,
        linha.id
      LIMIT
        ${perPage}
      OFFSET
        ${(page - 1) * perPage}
    `;

    const [contagem] = await tx.$queryRaw`
      SELECT
        count(*) FILTER (
          WHERE
            linha.situacao = 'pendente'
        ) AS pendentes,
        count(*) FILTER (
          WHERE
            linha.situacao = 'conciliada'
        ) AS conciliadas,
        count(*) FILTER (
          WHERE
            linha.situacao = 'ignorada'
        ) AS ignoradas
      FROM
        (
          ${BASE}
          WHERE
            x.tenant_id = ${tenantId}::uuid
            AND (
              ${conta}::uuid IS NULL
              OR x.conta_id = ${conta}::uuid
            )
        ) AS linha
    `;

    return {
      itens: linhas.map(linhaDoExtrato),
      total: numero(linhas[0]?.total) ?? 0,
      resumo: {
        pendentes: numero(contagem.pendentes),
        conciliadas: numero(contagem.conciliadas),
        ignoradas: numero(contagem.ignoradas),
      },
    };
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<LinhaDoExtrato | null>}
 */
export function buscarLinha(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      ${BASE}
      WHERE
        x.tenant_id = ${tenantId}::uuid
        AND x.id = ${id}::uuid
    `;

    return linha ? linhaDoExtrato(linha) : null;
  });
}

/**
 * Os pares possíveis de cada linha: lançamentos em aberto de saldo igual ao valor da linha e
 * vencimento a até `TOLERANCIA_DO_PAR_EM_DIAS` dias dela, na mesma natureza (entrada ↔ a receber);
 * e baixas da mesma conta, ainda sem linha, de valor igual e data a até a mesma distância. Os mais
 * próximos da data primeiro; no máximo `MAX_SUGESTOES` de cada.
 *
 * @param {string} tenantId
 * @param {string[]} linhaIds
 * @returns {Promise<Map<string, {
 *   lancamentos: { id: string, descricao: string, natureza: string, vencimento: string,
 *     saldoCentavos: number }[],
 *   baixas: { id: string, lancamentoId: string, descricao: string, data: string,
 *     valorCentavos: number }[],
 * }>>}
 */
export function sugerirPares(tenantId, linhaIds) {
  return getTenantClient(tenantId, async (tx) => {
    const sugestoes = new Map(linhaIds.map((id) => [id, { lancamentos: [], baixas: [] }]));
    const lancamentos = await tx.$queryRaw`
      SELECT
        x.id AS linha_id,
        c.id,
        c.descricao,
        c.natureza,
        c.vencimento,
        c.saldo
      FROM
        modulo_financeiro.fin_extrato_linha x
        CROSS JOIN LATERAL (
          SELECT
            l.id,
            l.descricao,
            l.natureza,
            to_char(l.vencimento, 'YYYY-MM-DD') AS vencimento,
            l.valor_centavos - ab.abatido AS saldo,
            abs(l.vencimento - x.data) AS distancia
          FROM
            modulo_financeiro.fin_lancamento l
            CROSS JOIN LATERAL (
              SELECT
                COALESCE(sum(b.valor_centavos + b.desconto_centavos), 0) AS abatido
              FROM
                modulo_financeiro.fin_baixa b
              WHERE
                b.tenant_id = l.tenant_id
                AND b.lancamento_id = l.id
                AND b.estornada_em IS NULL
            ) ab
          WHERE
            l.tenant_id = x.tenant_id
            AND l.excluido_em IS NULL
            AND l.natureza = CASE
              WHEN x.valor_centavos > 0 THEN 'receber'
              ELSE 'pagar'
            END
            AND l.valor_centavos - ab.abatido = abs(x.valor_centavos)
            AND abs(l.vencimento - x.data) <= ${LIMITES.TOLERANCIA_DO_PAR_EM_DIAS}
          ORDER BY
            distancia,
            l.vencimento,
            l.id
          LIMIT
            ${LIMITES.MAX_SUGESTOES}
        ) c
      WHERE
        x.tenant_id = ${tenantId}::uuid
        AND x.id = ANY (${linhaIds}::UUID[])
      ORDER BY
        x.id,
        c.distancia,
        c.vencimento,
        c.id
    `;
    const baixas = await tx.$queryRaw`
      SELECT
        x.id AS linha_id,
        c.id,
        c.lancamento_id,
        c.descricao,
        c.data,
        c.valor_centavos
      FROM
        modulo_financeiro.fin_extrato_linha x
        CROSS JOIN LATERAL (
          SELECT
            b.id,
            b.lancamento_id,
            l.descricao,
            to_char(b.data, 'YYYY-MM-DD') AS data,
            b.valor_centavos + b.juros_centavos AS valor_centavos,
            abs(b.data - x.data) AS distancia
          FROM
            modulo_financeiro.fin_baixa b
            JOIN modulo_financeiro.fin_lancamento l ON l.tenant_id = b.tenant_id
            AND l.id = b.lancamento_id
          WHERE
            b.tenant_id = x.tenant_id
            AND b.conta_id = x.conta_id
            AND b.estornada_em IS NULL
            AND b.valor_centavos + b.juros_centavos = abs(x.valor_centavos)
            AND l.natureza = CASE
              WHEN x.valor_centavos > 0 THEN 'receber'
              ELSE 'pagar'
            END
            AND abs(b.data - x.data) <= ${LIMITES.TOLERANCIA_DO_PAR_EM_DIAS}
            AND NOT EXISTS (
              SELECT
                1
              FROM
                modulo_financeiro.fin_extrato_linha y
              WHERE
                y.tenant_id = b.tenant_id
                AND y.baixa_id = b.id
            )
          ORDER BY
            distancia,
            b.data,
            b.id
          LIMIT
            ${LIMITES.MAX_SUGESTOES}
        ) c
      WHERE
        x.tenant_id = ${tenantId}::uuid
        AND x.id = ANY (${linhaIds}::UUID[])
      ORDER BY
        x.id,
        c.distancia,
        c.data,
        c.id
    `;

    for (const linha of lancamentos) {
      sugestoes.get(linha.linha_id)?.lancamentos.push({
        id: linha.id,
        descricao: linha.descricao,
        natureza: linha.natureza,
        vencimento: linha.vencimento,
        saldoCentavos: numero(linha.saldo),
      });
    }

    for (const linha of baixas) {
      sugestoes.get(linha.linha_id)?.baixas.push({
        id: linha.id,
        lancamentoId: linha.lancamento_id,
        descricao: linha.descricao,
        data: linha.data,
        valorCentavos: numero(linha.valor_centavos),
      });
    }

    return sugestoes;
  });
}

/**
 * A baixa com o sentido do lançamento, para conferir se casa com uma linha.
 *
 * @param {string} tenantId
 * @param {string} baixaId
 * @returns {Promise<{ contaId: string, valorCentavos: number, estornada: boolean,
 *   natureza: string } | null>}
 */
export function buscarBaixaParaConciliar(tenantId, baixaId) {
  return getTenantClient(tenantId, async (tx) => {
    const [baixa] = await tx.$queryRaw`
      SELECT
        b.conta_id,
        b.valor_centavos + b.juros_centavos AS valor_centavos,
        b.estornada_em,
        l.natureza
      FROM
        modulo_financeiro.fin_baixa b
        JOIN modulo_financeiro.fin_lancamento l ON l.tenant_id = b.tenant_id
        AND l.id = b.lancamento_id
      WHERE
        b.tenant_id = ${tenantId}::uuid
        AND b.id = ${baixaId}::uuid
    `;

    return baixa
      ? {
          contaId: baixa.conta_id,
          valorCentavos: numero(baixa.valor_centavos),
          estornada: baixa.estornada_em !== null,
          natureza: baixa.natureza,
        }
      : null;
  });
}

/**
 * Liga a linha à baixa se ela ainda está como foi lida (`tentativas`), não foi ignorada e não
 * tem baixa ativa. Uma baixa só concilia com uma linha (índice único).
 *
 * @param {string} tenantId
 * @param {{ linhaId: string, baixaId: string, tentativas: number }} dados
 * @returns {Promise<'ligada' | 'mudou' | 'baixa_em_uso'>}
 */
export async function ligarBaixa(tenantId, { linhaId, baixaId, tentativas }) {
  try {
    const ligadas = await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        UPDATE modulo_financeiro.fin_extrato_linha x
        SET
          baixa_id = ${baixaId}::uuid,
          tentativas = x.tentativas + 1
        WHERE
          x.tenant_id = ${tenantId}::uuid
          AND x.id = ${linhaId}::uuid
          AND x.tentativas = ${tentativas}
          AND x.ignorada_em IS NULL
          AND EXISTS (
            SELECT
              1
            FROM
              modulo_financeiro.fin_baixa ativa
            WHERE
              ativa.tenant_id = x.tenant_id
              AND ativa.id = ${baixaId}::uuid
              AND ativa.estornada_em IS NULL
            FOR SHARE
          )
          AND (
            x.baixa_id IS NULL
            OR EXISTS (
              SELECT
                1
              FROM
                modulo_financeiro.fin_baixa b
              WHERE
                b.tenant_id = x.tenant_id
                AND b.id = x.baixa_id
                AND b.estornada_em IS NOT NULL
            )
          )
        RETURNING
          x.id
      `,
    );

    return ligadas.length > 0 ? 'ligada' : 'mudou';
  } catch (erro) {
    if (violouUnicidade(erro)) {
      return 'baixa_em_uso';
    }

    throw erro;
  }
}

/**
 * Solta a linha da baixa que ela tinha quando foi lida; a baixa continua valendo.
 *
 * @param {string} tenantId
 * @param {string} linhaId
 * @param {string} baixaId
 * @returns {Promise<boolean>}
 */
export function soltarLinha(tenantId, linhaId, baixaId) {
  return getTenantClient(tenantId, async (tx) => {
    const soltas = await tx.$queryRaw`
      UPDATE modulo_financeiro.fin_extrato_linha
      SET
        baixa_id = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${linhaId}::uuid
        AND baixa_id = ${baixaId}::uuid
      RETURNING
        id
    `;

    return soltas.length > 0;
  });
}

/**
 * Ignora uma linha pendente (solta a baixa estornada que ela ainda guardava) ou reabre uma
 * ignorada. Devolve `false` se a linha não estava no estado esperado.
 *
 * @param {string} tenantId
 * @param {string} linhaId
 * @param {{ ignorar: boolean, usuarioId: string }} acao
 * @returns {Promise<boolean>}
 */
export function mudarIgnorada(tenantId, linhaId, { ignorar, usuarioId }) {
  return getTenantClient(tenantId, async (tx) => {
    const mudadas = ignorar
      ? await tx.$queryRaw`
        UPDATE modulo_financeiro.fin_extrato_linha x
        SET
          ignorada_em = now(),
          ignorada_por = ${usuarioId}::uuid,
          baixa_id = NULL
        WHERE
          x.tenant_id = ${tenantId}::uuid
          AND x.id = ${linhaId}::uuid
          AND x.ignorada_em IS NULL
          AND (
            x.baixa_id IS NULL
            OR EXISTS (
              SELECT
                1
              FROM
                modulo_financeiro.fin_baixa b
              WHERE
                b.tenant_id = x.tenant_id
                AND b.id = x.baixa_id
                AND b.estornada_em IS NOT NULL
            )
          )
        RETURNING
          x.id
      `
      : await tx.$queryRaw`
        UPDATE modulo_financeiro.fin_extrato_linha
        SET
          ignorada_em = NULL,
          ignorada_por = NULL
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${linhaId}::uuid
          AND ignorada_em IS NOT NULL
        RETURNING
          id
      `;

    return mudadas.length > 0;
  });
}
