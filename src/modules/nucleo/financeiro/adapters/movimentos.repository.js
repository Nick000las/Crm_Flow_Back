/**
 * @file Persistência dos movimentos do financeiro (M7.1): baixas (com trava do lançamento,
 * idempotência pela chave, estorno e comprovante) e transferências entre contas.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/** @param {unknown} valor */
const numero = (valor) => (valor === null || valor === undefined ? null : Number(valor));

const COLUNAS_DA_BAIXA = Prisma.sql`
  id, lancamento_id, conta_id, chave, forma, valor_centavos, juros_centavos, desconto_centavos,
  to_char(data, 'YYYY-MM-DD') AS data, comprovante_arquivo_id, estornada_em, estornada_por,
  motivo_estorno, criado_por, created_at
`;

/** @param {Record<string, any>} linha */
function baixa(linha) {
  return {
    id: linha.id,
    lancamentoId: linha.lancamento_id,
    contaId: linha.conta_id,
    chave: linha.chave,
    forma: linha.forma,
    valorCentavos: numero(linha.valor_centavos),
    jurosCentavos: numero(linha.juros_centavos),
    descontoCentavos: numero(linha.desconto_centavos),
    data: linha.data,
    temComprovante: linha.comprovante_arquivo_id !== null,
    comprovanteArquivoId: linha.comprovante_arquivo_id,
    estornadaEm: linha.estornada_em,
    estornadaPor: linha.estornada_por,
    motivoEstorno: linha.motivo_estorno,
    criadoPor: linha.criado_por,
    criadoEm: linha.created_at,
  };
}

/** @typedef {ReturnType<typeof baixa>} LinhaDeBaixa */

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} chave
 */
async function baixaPelaChave(tx, tenantId, chave) {
  const [linha] = await tx.$queryRaw`
    SELECT
      ${COLUNAS_DA_BAIXA}
    FROM
      modulo_financeiro.fin_baixa
    WHERE
      tenant_id = ${tenantId}::uuid
      AND chave = ${chave}::uuid
  `;

  return linha ? baixa(linha) : null;
}

/**
 * @typedef {{
 *   lancamento: null | { natureza: string, valorCentavos: number, abatidoCentavos: number,
 *     excluido: boolean },
 *   conta: null | { arquivada: boolean },
 *   repetida: LinhaDeBaixa | null,
 * }} EstadoDaBaixa
 */

/**
 * Registra a baixa com o lançamento travado (`FOR UPDATE`), para que duas baixas simultâneas
 * nunca passem do saldo. `decidir` (o service) recebe o estado e devolve os dados a gravar, ou
 * lança o erro; se a chave já foi usada, devolve a baixa que existe sem gravar nada. `aoCriar`
 * roda na mesma transação, só para a baixa nova.
 *
 * @param {string} tenantId
 * @param {{ lancamentoId: string, chave: string, contaId: string }} pedido
 * @param {(estado: EstadoDaBaixa) => {
 *   forma: string, valorCentavos: number, jurosCentavos: number, descontoCentavos: number,
 *   data: string, criadoPor: string,
 * } | { repetida: LinhaDeBaixa }} decidir
 * @param {(tx: import('@prisma/client').Prisma.TransactionClient, baixa: LinhaDeBaixa) =>
 *   Promise<T>} aoCriar
 * @template T
 * @returns {Promise<{ baixa: LinhaDeBaixa, criada: boolean, resultado?: T }>}
 */
export function registrarBaixa(tenantId, { lancamentoId, chave, contaId }, decidir, aoCriar) {
  return getTenantClient(tenantId, async (tx) => {
    // Trava primeiro e soma depois, em comandos separados: a soma enxerga a baixa que outra
    // transação gravou enquanto esta esperava a trava (a mesma consulta veria a foto antiga).
    const [lancamento] = await tx.$queryRaw`
      SELECT
        natureza,
        valor_centavos,
        excluido_em
      FROM
        modulo_financeiro.fin_lancamento
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${lancamentoId}::uuid
      FOR UPDATE
    `;

    const [abatido] = await tx.$queryRaw`
      SELECT
        COALESCE(sum(valor_centavos + desconto_centavos), 0) AS centavos
      FROM
        modulo_financeiro.fin_baixa
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lancamento_id = ${lancamentoId}::uuid
        AND estornada_em IS NULL
    `;

    const [conta] = await tx.$queryRaw`
      SELECT
        arquivada_em
      FROM
        modulo_financeiro.fin_conta
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${contaId}::uuid
    `;

    const estado = {
      lancamento: lancamento
        ? {
            natureza: lancamento.natureza,
            valorCentavos: numero(lancamento.valor_centavos),
            abatidoCentavos: numero(abatido.centavos),
            excluido: lancamento.excluido_em !== null,
          }
        : null,
      conta: conta ? { arquivada: conta.arquivada_em !== null } : null,
      repetida: await baixaPelaChave(tx, tenantId, chave),
    };
    const decisao = decidir(estado);

    if ('repetida' in decisao) {
      return { baixa: decisao.repetida, criada: false };
    }

    const [linha] = await tx.$queryRaw`
      INSERT INTO
        modulo_financeiro.fin_baixa (
          tenant_id,
          lancamento_id,
          conta_id,
          chave,
          forma,
          valor_centavos,
          juros_centavos,
          desconto_centavos,
          data,
          criado_por
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${lancamentoId}::uuid,
          ${contaId}::uuid,
          ${chave}::uuid,
          ${decisao.forma},
          ${decisao.valorCentavos}::bigint,
          ${decisao.jurosCentavos}::bigint,
          ${decisao.descontoCentavos}::bigint,
          ${decisao.data}::date,
          ${decisao.criadoPor}::uuid
        )
      ON CONFLICT (tenant_id, chave) DO NOTHING
      RETURNING
        id
    `;

    // A mesma chave gravada por outro pedido ao mesmo tempo: `decidir` confere se é o mesmo
    // pedido (devolve a que existe) ou outro (409).
    if (!linha) {
      const repetida = decidir({ ...estado, repetida: await baixaPelaChave(tx, tenantId, chave) });

      return { baixa: /** @type {{ repetida: LinhaDeBaixa }} */ (repetida).repetida, criada: false };
    }

    const [criada] = await tx.$queryRaw`
      SELECT
        ${COLUNAS_DA_BAIXA}
      FROM
        modulo_financeiro.fin_baixa
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${linha.id}::uuid
    `;

    const nova = baixa(criada);

    return { baixa: nova, criada: true, resultado: await aoCriar(tx, nova) };
  });
}

/**
 * @param {string} tenantId
 * @param {{ lancamentoId?: string, id?: string }} filtro
 * @returns {Promise<LinhaDeBaixa[]>}
 */
export function listarBaixas(tenantId, { lancamentoId, id }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        ${COLUNAS_DA_BAIXA}
      FROM
        modulo_financeiro.fin_baixa
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          ${lancamentoId ?? null}::uuid IS NULL
          OR lancamento_id = ${lancamentoId ?? null}::uuid
        )
        AND (
          ${id ?? null}::uuid IS NULL
          OR id = ${id ?? null}::uuid
        )
      ORDER BY
        data,
        created_at,
        id
    `;

    return linhas.map(baixa);
  });
}

/**
 * Estorna a baixa ainda ativa e, na mesma transação, chama `acertar` (as comissões ligadas a ela).
 * O lançamento é travado antes, como na baixa: as duas nunca correm juntas.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ usuarioId: string, motivo: string }} estorno
 * @param {(tx: import('@prisma/client').Prisma.TransactionClient,
 *   estorno: { baixaId: string, lancamentoId: string }) => Promise<void>} acertar
 * @returns {Promise<'estornada' | 'ja_estornada' | null>}
 */
export function estornarBaixa(tenantId, id, { usuarioId, motivo }, acertar) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$queryRaw`
      SELECT
        l.id
      FROM
        modulo_financeiro.fin_lancamento l
        JOIN modulo_financeiro.fin_baixa b ON b.tenant_id = l.tenant_id
        AND b.lancamento_id = l.id
      WHERE
        b.tenant_id = ${tenantId}::uuid
        AND b.id = ${id}::uuid
      FOR UPDATE OF
        l
    `;

    const [linha] = await tx.$queryRaw`
      UPDATE modulo_financeiro.fin_baixa
      SET
        estornada_em = now(),
        estornada_por = ${usuarioId}::uuid,
        motivo_estorno = ${motivo}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND estornada_em IS NULL
      RETURNING
        lancamento_id
    `;

    if (linha) {
      await acertar(tx, { baixaId: id, lancamentoId: linha.lancamento_id });

      return 'estornada';
    }

    const [existe] = await tx.$queryRaw`
      SELECT
        1
      FROM
        modulo_financeiro.fin_baixa
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `;

    return existe ? 'ja_estornada' : null;
  });
}

/**
 * Põe o comprovante na baixa ativa e devolve o anterior (para o armazenamento apagar).
 *
 * @param {string} tenantId
 * @param {string} baixaId
 * @param {string} arquivoId
 * @returns {Promise<{ anterior: string | null } | null>} `null`: baixa ausente ou estornada
 */
export function trocarComprovante(tenantId, baixaId, arquivoId) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      UPDATE modulo_financeiro.fin_baixa b
      SET
        comprovante_arquivo_id = ${arquivoId}::uuid
      FROM
        (
          SELECT
            id,
            comprovante_arquivo_id AS anterior
          FROM
            modulo_financeiro.fin_baixa
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ${baixaId}::uuid
          FOR UPDATE
        ) antes
      WHERE
        b.tenant_id = ${tenantId}::uuid
        AND b.id = antes.id
        AND b.estornada_em IS NULL
      RETURNING
        antes.anterior
    `;

    return linha ? { anterior: linha.anterior } : null;
  });
}

/** @param {Record<string, any>} linha */
function transferencia(linha) {
  return {
    id: linha.id,
    contaOrigemId: linha.conta_origem_id,
    contaDestinoId: linha.conta_destino_id,
    valorCentavos: numero(linha.valor_centavos),
    data: linha.data,
    descricao: linha.descricao,
    estornadaEm: linha.estornada_em,
    estornadaPor: linha.estornada_por,
    motivoEstorno: linha.motivo_estorno,
    criadoPor: linha.criado_por,
    criadoEm: linha.created_at,
  };
}

const COLUNAS_DA_TRANSFERENCIA = Prisma.sql`
  id, chave, conta_origem_id, conta_destino_id, valor_centavos, to_char(data, 'YYYY-MM-DD') AS data,
  descricao, estornada_em, estornada_por, motivo_estorno, criado_por, created_at
`;

/**
 * Grava a transferência; a chave repetida devolve a que já existe (`criada: false`).
 *
 * @param {string} tenantId
 * @param {{
 *   chave: string, contaOrigemId: string, contaDestinoId: string, valorCentavos: number,
 *   data: string, descricao: string | null, criadoPor: string,
 * }} dados
 */
export function registrarTransferencia(tenantId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const [nova] = await tx.$queryRaw`
      INSERT INTO
        modulo_financeiro.fin_transferencia (
          tenant_id,
          chave,
          conta_origem_id,
          conta_destino_id,
          valor_centavos,
          data,
          descricao,
          criado_por
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.chave}::uuid,
          ${dados.contaOrigemId}::uuid,
          ${dados.contaDestinoId}::uuid,
          ${dados.valorCentavos}::bigint,
          ${dados.data}::date,
          ${dados.descricao},
          ${dados.criadoPor}::uuid
        )
      ON CONFLICT (tenant_id, chave) DO NOTHING
      RETURNING
        id
    `;

    const [linha] = await tx.$queryRaw`
      SELECT
        ${COLUNAS_DA_TRANSFERENCIA}
      FROM
        modulo_financeiro.fin_transferencia
      WHERE
        tenant_id = ${tenantId}::uuid
        AND chave = ${dados.chave}::uuid
    `;

    return { transferencia: transferencia(linha), criada: Boolean(nova) };
  });
}

/**
 * @param {string} tenantId
 * @param {{ contaId?: string, de?: string, ate?: string, page: number, perPage: number }} filtro
 */
export function listarTransferencias(tenantId, { contaId, de, ate, page, perPage }) {
  return getTenantClient(tenantId, async (tx) => {
    const conta = contaId ?? null;
    const linhas = await tx.$queryRaw`
      SELECT
        ${COLUNAS_DA_TRANSFERENCIA},
        count(*) OVER () AS total
      FROM
        modulo_financeiro.fin_transferencia
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          ${conta}::uuid IS NULL
          OR ${conta}::uuid IN (conta_origem_id, conta_destino_id)
        )
        AND (
          ${de ?? null}::date IS NULL
          OR data >= ${de ?? null}::date
        )
        AND (
          ${ate ?? null}::date IS NULL
          OR data <= ${ate ?? null}::date
        )
      ORDER BY
        data DESC,
        created_at DESC,
        id
      LIMIT
        ${perPage}
      OFFSET
        ${(page - 1) * perPage}
    `;

    return { itens: linhas.map(transferencia), total: numero(linhas[0]?.total) ?? 0 };
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ usuarioId: string, motivo: string }} estorno
 * @returns {Promise<'estornada' | 'ja_estornada' | null>}
 */
export function estornarTransferencia(tenantId, id, { usuarioId, motivo }) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      UPDATE modulo_financeiro.fin_transferencia
      SET
        estornada_em = now(),
        estornada_por = ${usuarioId}::uuid,
        motivo_estorno = ${motivo}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND estornada_em IS NULL
      RETURNING
        id
    `;

    if (linha) {
      return 'estornada';
    }

    const [existe] = await tx.$queryRaw`
      SELECT
        1
      FROM
        modulo_financeiro.fin_transferencia
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `;

    return existe ? 'ja_estornada' : null;
  });
}
