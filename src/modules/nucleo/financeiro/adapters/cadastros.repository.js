/**
 * @file Persistência dos cadastros do financeiro (M7.1): categorias e contas, com o saldo atual de
 * cada conta calculado das baixas e transferências ativas.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { CHAVES_DO_OUTRO } from '../constants.js';

const SQLSTATE_UNICIDADE = '23505';

/**
 * O nome repetido gravado por outra requisição entre a checagem e o `UPDATE` (índice único).
 *
 * @param {unknown} erro
 */
export function violouUnicidade(erro) {
  const falha = /** @type {{ meta?: { code?: string }, message?: string }} */ (erro);

  return (
    falha?.meta?.code === SQLSTATE_UNICIDADE || String(falha?.message).includes(SQLSTATE_UNICIDADE)
  );
}

/**
 * @template T
 * @param {() => Promise<T>} gravar
 * @param {T} comoConflito
 * @returns {Promise<T>}
 */
export async function conflitoSeRepetido(gravar, comoConflito) {
  try {
    return await gravar();
  } catch (erro) {
    if (violouUnicidade(erro)) {
      return comoConflito;
    }

    throw erro;
  }
}

/** @param {unknown} valor */
const numero = (valor) => (valor === null || valor === undefined ? null : Number(valor));

/** @param {Record<string, any>} linha */
function categoria(linha) {
  return {
    id: linha.id,
    tipo: linha.tipo,
    nome: linha.nome,
    padrao: linha.chave_padrao !== null,
    // A categoria "Outro": o lançamento nela exige o texto livre, e ela não é arquivada.
    exigeDetalhe: CHAVES_DO_OUTRO.includes(linha.chave_padrao),
    arquivada: linha.arquivada_em !== null,
  };
}

/**
 * @param {string} tenantId
 * @param {{ incluirArquivadas?: boolean }} [opcoes]
 */
export function listarCategorias(tenantId, { incluirArquivadas = false } = {}) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        id,
        tipo,
        nome,
        chave_padrao,
        arquivada_em
      FROM
        modulo_financeiro.fin_categoria
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          ${incluirArquivadas}::boolean
          OR arquivada_em IS NULL
        )
      ORDER BY
        tipo,
        lower(nome)
    `;

    return linhas.map(categoria);
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
export function buscarCategoria(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      SELECT
        id,
        tipo,
        nome,
        chave_padrao,
        arquivada_em
      FROM
        modulo_financeiro.fin_categoria
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `;

    return linha ? categoria(linha) : null;
  });
}

/**
 * Semeia as categorias padrão. Idempotente: a chave padrão barra a repetição. Uma categoria que o
 * tenant criou com o nome de uma padrão (no mesmo tipo) é adotada: ganha a chave, em vez de o
 * nome repetido barrar a padrão para sempre (o "Outro" precisa existir).
 *
 * @param {string} tenantId
 * @param {readonly { chave: string, tipo: string, nome: string }[]} padrao
 * @returns {Promise<number>} quantas foram criadas agora
 */
export function semearCategorias(tenantId, padrao) {
  const chaves = padrao.map((item) => item.chave);
  const tipos = padrao.map((item) => item.tipo);
  const nomes = padrao.map((item) => item.nome);

  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      UPDATE modulo_financeiro.fin_categoria c
      SET
        chave_padrao = t.chave,
        updated_at = now()
      FROM
        unnest(${chaves}::TEXT[], ${tipos}::TEXT[], ${nomes}::TEXT[]) AS t (chave, tipo, nome)
      WHERE
        c.tenant_id = ${tenantId}::uuid
        AND c.chave_padrao IS NULL
        AND c.tipo = t.tipo
        AND lower(btrim(c.nome)) = lower(btrim(t.nome))
        AND NOT EXISTS (
          SELECT
            1
          FROM
            modulo_financeiro.fin_categoria ja
          WHERE
            ja.tenant_id = c.tenant_id
            AND ja.chave_padrao = t.chave
        )
    `;

    return tx.$executeRaw`
      INSERT INTO
        modulo_financeiro.fin_categoria (tenant_id, chave_padrao, tipo, nome)
      SELECT
        ${tenantId}::uuid,
        chave,
        tipo,
        nome
      FROM
        unnest(${chaves}::TEXT[], ${tipos}::TEXT[], ${nomes}::TEXT[]) AS t (chave, tipo, nome)
      ON CONFLICT DO NOTHING
    `;
  });
}

/**
 * @param {string} tenantId
 * @param {{ tipo: string, nome: string }} dados
 * @returns {Promise<ReturnType<typeof categoria> | null>} `null`: nome repetido no tipo
 */
export function criarCategoria(tenantId, { tipo, nome }) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      INSERT INTO
        modulo_financeiro.fin_categoria (tenant_id, tipo, nome)
      VALUES
        (${tenantId}::uuid, ${tipo}, ${nome})
      ON CONFLICT DO NOTHING
      RETURNING
        id,
        tipo,
        nome,
        chave_padrao,
        arquivada_em
    `;

    return linha ? categoria(linha) : null;
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome?: string, arquivada?: boolean }} dados
 * @returns {Promise<{ categoria?: ReturnType<typeof categoria>, conflito?: true } | null>}
 */
export function editarCategoria(tenantId, id, { nome, arquivada }) {
  return conflitoSeRepetido(() => gravarCategoria(tenantId, id, { nome, arquivada }), {
    conflito: true,
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome?: string, arquivada?: boolean }} dados
 * @returns {Promise<{ categoria?: ReturnType<typeof categoria>, conflito?: true } | null>}
 */
function gravarCategoria(tenantId, id, { nome, arquivada }) {
  return getTenantClient(tenantId, async (tx) => {
    if (nome !== undefined) {
      const [repetida] = await tx.$queryRaw`
        SELECT
          1
        FROM
          modulo_financeiro.fin_categoria c
          JOIN modulo_financeiro.fin_categoria alvo ON alvo.tenant_id = c.tenant_id
          AND alvo.id = ${id}::uuid
        WHERE
          c.tenant_id = ${tenantId}::uuid
          AND c.id <> alvo.id
          AND c.tipo = alvo.tipo
          AND lower(btrim(c.nome)) = lower(btrim(${nome}))
      `;

      if (repetida) {
        return { conflito: true };
      }
    }

    const [linha] = await tx.$queryRaw`
      UPDATE modulo_financeiro.fin_categoria
      SET
        nome = COALESCE(${nome ?? null}, nome),
        arquivada_em = CASE
          WHEN ${arquivada ?? null}::boolean IS NULL THEN arquivada_em
          WHEN ${arquivada ?? null}::boolean THEN COALESCE(arquivada_em, now())
          ELSE NULL
        END,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
      RETURNING
        id,
        tipo,
        nome,
        chave_padrao,
        arquivada_em
    `;

    return linha ? { categoria: categoria(linha) } : null;
  });
}

/** @param {Record<string, any>} linha */
function conta(linha) {
  return {
    id: linha.id,
    nome: linha.nome,
    saldoInicialCentavos: numero(linha.saldo_inicial_centavos),
    saldoAtualCentavos: numero(linha.saldo_atual_centavos),
    arquivada: linha.arquivada_em !== null,
  };
}

/**
 * Contas com o saldo atual: inicial + recebido − pago (valor + juros das baixas ativas) +
 * transferências recebidas − enviadas (ativas).
 *
 * @param {string} tenantId
 * @param {{ id?: string, incluirArquivadas?: boolean }} [filtro]
 */
export function listarContas(tenantId, { id, incluirArquivadas = true } = {}) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        c.id,
        c.nome,
        c.saldo_inicial_centavos,
        c.arquivada_em,
        c.saldo_inicial_centavos + COALESCE(
          (
            SELECT
              sum(
                CASE
                  WHEN l.natureza = 'receber' THEN b.valor_centavos + b.juros_centavos
                  ELSE - (b.valor_centavos + b.juros_centavos)
                END
              )
            FROM
              modulo_financeiro.fin_baixa b
              JOIN modulo_financeiro.fin_lancamento l ON l.tenant_id = b.tenant_id
              AND l.id = b.lancamento_id
            WHERE
              b.tenant_id = c.tenant_id
              AND b.conta_id = c.id
              AND b.estornada_em IS NULL
          ),
          0
        ) + COALESCE(
          (
            SELECT
              sum(
                CASE
                  WHEN t.conta_destino_id = c.id THEN t.valor_centavos
                  ELSE - t.valor_centavos
                END
              )
            FROM
              modulo_financeiro.fin_transferencia t
            WHERE
              t.tenant_id = c.tenant_id
              AND c.id IN (t.conta_origem_id, t.conta_destino_id)
              AND t.estornada_em IS NULL
          ),
          0
        ) AS saldo_atual_centavos
      FROM
        modulo_financeiro.fin_conta c
      WHERE
        c.tenant_id = ${tenantId}::uuid
        AND (
          ${id ?? null}::uuid IS NULL
          OR c.id = ${id ?? null}::uuid
        )
        AND (
          ${incluirArquivadas}::boolean
          OR c.arquivada_em IS NULL
        )
      ORDER BY
        lower(c.nome)
    `;

    return linhas.map(conta);
  });
}

/**
 * @param {string} tenantId
 * @param {{ nome: string, saldoInicialCentavos: number }} dados
 * @returns {Promise<string | null>} id da conta; `null`: nome repetido
 */
export function criarConta(tenantId, { nome, saldoInicialCentavos }) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      INSERT INTO
        modulo_financeiro.fin_conta (tenant_id, nome, saldo_inicial_centavos)
      VALUES
        (${tenantId}::uuid, ${nome}, ${saldoInicialCentavos}::bigint)
      ON CONFLICT DO NOTHING
      RETURNING
        id
    `;

    return linha?.id ?? null;
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome?: string, saldoInicialCentavos?: number, arquivada?: boolean }} dados
 * @returns {Promise<'ok' | 'conflito' | null>}
 */
export function editarConta(tenantId, id, dados) {
  return conflitoSeRepetido(() => gravarConta(tenantId, id, dados), 'conflito');
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome?: string, saldoInicialCentavos?: number, arquivada?: boolean }} dados
 * @returns {Promise<'ok' | 'conflito' | null>}
 */
function gravarConta(tenantId, id, { nome, saldoInicialCentavos, arquivada }) {
  return getTenantClient(tenantId, async (tx) => {
    if (nome !== undefined) {
      const [repetida] = await tx.$queryRaw`
        SELECT
          1
        FROM
          modulo_financeiro.fin_conta
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id <> ${id}::uuid
          AND lower(btrim(nome)) = lower(btrim(${nome}))
      `;

      if (repetida) {
        return 'conflito';
      }
    }

    const alteradas = await tx.$executeRaw`
      UPDATE modulo_financeiro.fin_conta
      SET
        nome = COALESCE(${nome ?? null}, nome),
        saldo_inicial_centavos = COALESCE(${saldoInicialCentavos ?? null}::bigint, saldo_inicial_centavos),
        arquivada_em = CASE
          WHEN ${arquivada ?? null}::boolean IS NULL THEN arquivada_em
          WHEN ${arquivada ?? null}::boolean THEN COALESCE(arquivada_em, now())
          ELSE NULL
        END,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `;

    return alteradas > 0 ? 'ok' : null;
  });
}
