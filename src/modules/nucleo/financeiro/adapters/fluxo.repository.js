/**
 * @file Somas do fluxo de caixa do financeiro (M7.1): saldo antes do período, realizado (baixas
 * e transferências ativas, pela data) e previsto (saldo em aberto, pelo vencimento), por período.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/** @param {unknown} valor */
const numero = (valor) => Number(valor ?? 0);

/** Unidade do `date_trunc` de cada agrupamento. */
const UNIDADES = Object.freeze({ dia: 'day', semana: 'week', mes: 'month' });

/**
 * @typedef {{ de: string, ate: string, agrupar: string, contaId: string | null }} PeriodoDoFluxo
 */

/**
 * Tudo que o fluxo precisa numa transação (uma foto só). Sem conta, as transferências se anulam
 * e ficam fora; com conta, entram e saem dela, e o previsto não se aplica (lançamento em aberto
 * ainda não tem conta).
 *
 * @param {string} tenantId
 * @param {PeriodoDoFluxo} periodo
 */
export function somarFluxo(tenantId, { de, ate, agrupar, contaId }) {
  const unidade = UNIDADES[agrupar];

  return getTenantClient(tenantId, async (tx) => {
    const [antes] = await tx.$queryRaw`
      SELECT
        (
          SELECT
            COALESCE(sum(saldo_inicial_centavos), 0)
          FROM
            modulo_financeiro.fin_conta
          WHERE
            tenant_id = ${tenantId}::uuid
            AND (
              ${contaId}::uuid IS NULL
              OR id = ${contaId}::uuid
            )
        ) + (
          SELECT
            COALESCE(
              sum(
                CASE
                  WHEN l.natureza = 'receber' THEN b.valor_centavos + b.juros_centavos
                  ELSE - (b.valor_centavos + b.juros_centavos)
                END
              ),
              0
            )
          FROM
            modulo_financeiro.fin_baixa b
            JOIN modulo_financeiro.fin_lancamento l ON l.tenant_id = b.tenant_id
            AND l.id = b.lancamento_id
          WHERE
            b.tenant_id = ${tenantId}::uuid
            AND b.estornada_em IS NULL
            AND b.data < ${de}::date
            AND (
              ${contaId}::uuid IS NULL
              OR b.conta_id = ${contaId}::uuid
            )
        ) + (
          SELECT
            COALESCE(
              sum(
                CASE
                  WHEN t.conta_destino_id = ${contaId}::uuid THEN t.valor_centavos
                  ELSE - t.valor_centavos
                END
              ),
              0
            )
          FROM
            modulo_financeiro.fin_transferencia t
          WHERE
            t.tenant_id = ${tenantId}::uuid
            AND ${contaId}::uuid IS NOT NULL
            AND ${contaId}::uuid IN (t.conta_origem_id, t.conta_destino_id)
            AND t.estornada_em IS NULL
            AND t.data < ${de}::date
        ) AS saldo
    `;

    const realizado = await tx.$queryRaw`
      SELECT
        to_char(date_trunc(${unidade}, b.data::timestamp), 'YYYY-MM-DD') AS periodo,
        COALESCE(
          sum(b.valor_centavos + b.juros_centavos) FILTER (
            WHERE
              l.natureza = 'receber'
          ),
          0
        ) AS entradas,
        COALESCE(
          sum(b.valor_centavos + b.juros_centavos) FILTER (
            WHERE
              l.natureza = 'pagar'
          ),
          0
        ) AS saidas
      FROM
        modulo_financeiro.fin_baixa b
        JOIN modulo_financeiro.fin_lancamento l ON l.tenant_id = b.tenant_id
        AND l.id = b.lancamento_id
      WHERE
        b.tenant_id = ${tenantId}::uuid
        AND b.estornada_em IS NULL
        AND b.data BETWEEN ${de}::date AND ${ate}::date
        AND (
          ${contaId}::uuid IS NULL
          OR b.conta_id = ${contaId}::uuid
        )
      GROUP BY
        1
    `;

    const transferencias = contaId
      ? await tx.$queryRaw`
        SELECT
          to_char(date_trunc(${unidade}, data::timestamp), 'YYYY-MM-DD') AS periodo,
          COALESCE(
            sum(valor_centavos) FILTER (
              WHERE
                conta_destino_id = ${contaId}::uuid
            ),
            0
          ) AS entradas,
          COALESCE(
            sum(valor_centavos) FILTER (
              WHERE
                conta_origem_id = ${contaId}::uuid
            ),
            0
          ) AS saidas
        FROM
          modulo_financeiro.fin_transferencia
        WHERE
          tenant_id = ${tenantId}::uuid
          AND ${contaId}::uuid IN (conta_origem_id, conta_destino_id)
          AND estornada_em IS NULL
          AND data BETWEEN ${de}::date AND ${ate}::date
        GROUP BY
          1
      `
      : [];

    const previsto = contaId
      ? []
      : await tx.$queryRaw`
        SELECT
          to_char(date_trunc(${unidade}, l.vencimento::timestamp), 'YYYY-MM-DD') AS periodo,
          COALESCE(
            sum(l.valor_centavos - COALESCE(b.abatido, 0)) FILTER (
              WHERE
                l.natureza = 'receber'
            ),
            0
          ) AS entradas,
          COALESCE(
            sum(l.valor_centavos - COALESCE(b.abatido, 0)) FILTER (
              WHERE
                l.natureza = 'pagar'
            ),
            0
          ) AS saidas
        FROM
          modulo_financeiro.fin_lancamento l
          LEFT JOIN LATERAL (
            SELECT
              sum(valor_centavos + desconto_centavos) AS abatido
            FROM
              modulo_financeiro.fin_baixa
            WHERE
              tenant_id = l.tenant_id
              AND lancamento_id = l.id
              AND estornada_em IS NULL
          ) b ON TRUE
        WHERE
          l.tenant_id = ${tenantId}::uuid
          AND l.excluido_em IS NULL
          AND l.vencimento BETWEEN ${de}::date AND ${ate}::date
          AND l.valor_centavos > COALESCE(b.abatido, 0)
        GROUP BY
          1
      `;

    /** @param {Record<string, any>[]} linhas */
    const porPeriodo = (linhas) =>
      new Map(
        linhas.map((linha) => [
          linha.periodo,
          { entradas: numero(linha.entradas), saidas: numero(linha.saidas) },
        ]),
      );

    return {
      saldoAntesCentavos: numero(antes.saldo),
      realizado: porPeriodo(realizado),
      transferencias: porPeriodo(transferencias),
      previsto: porPeriodo(previsto),
    };
  });
}

/**
 * O que está em atraso hoje (saldo em aberto, vencimento antes de `hoje`, fora da lixeira), a
 * receber e a pagar. Fica fora dos períodos do fluxo (decisão do dono, 20/12): é o resumo da aba
 * de atrasados.
 *
 * @param {string} tenantId
 * @param {string} hoje
 * @returns {Promise<Record<'receber' | 'pagar', { centavos: number, quantidade: number }>>}
 */
export function somarAtrasados(tenantId, hoje) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        l.natureza,
        sum(l.valor_centavos - COALESCE(b.abatido, 0)) AS centavos,
        count(*) AS quantidade
      FROM
        modulo_financeiro.fin_lancamento l
        LEFT JOIN LATERAL (
          SELECT
            sum(valor_centavos + desconto_centavos) AS abatido
          FROM
            modulo_financeiro.fin_baixa
          WHERE
            tenant_id = l.tenant_id
            AND lancamento_id = l.id
            AND estornada_em IS NULL
        ) b ON TRUE
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND l.excluido_em IS NULL
        AND l.vencimento < ${hoje}::date
        AND l.valor_centavos > COALESCE(b.abatido, 0)
      GROUP BY
        l.natureza
    `;
    const resumo = {
      receber: { centavos: 0, quantidade: 0 },
      pagar: { centavos: 0, quantidade: 0 },
    };

    for (const linha of linhas) {
      resumo[linha.natureza] = { centavos: numero(linha.centavos), quantidade: numero(linha.quantidade) };
    }

    return resumo;
  });
}
