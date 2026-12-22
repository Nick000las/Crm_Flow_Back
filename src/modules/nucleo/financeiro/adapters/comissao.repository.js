/**
 * @file Persistência da comissão (M7.4): profissionais, especialidades e convênios, e as comissões
 * geradas pela baixa. Gerar e acertar correm na transação de quem dá ou estorna a baixa.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { COMISSAO, ESTADOS_DA_COMISSAO, LIMITES, NATUREZAS, TIPOS_DE_SERIE } from '../constants.js';
import { conflitoSeRepetido } from './cadastros.repository.js';

/** @typedef {import('@prisma/client').Prisma.TransactionClient} Tx */

const CONFLITO = Object.freeze({ conflito: true });

/** @param {Record<string, any>} linha */
const classificacao = (linha) => ({
  id: linha.id,
  tipo: linha.tipo,
  nome: linha.nome,
  arquivada: linha.arquivada_em !== null,
});

const COLUNAS_DA_CLASSIFICACAO = Prisma.sql`id, tipo, nome, arquivada_em`;

/**
 * @param {string} tenantId
 * @param {{ tipo?: string, incluirArquivadas?: boolean }} filtro
 */
export function listarClassificacoes(tenantId, { tipo, incluirArquivadas = false }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        ${COLUNAS_DA_CLASSIFICACAO}
      FROM
        modulo_financeiro.fin_classificacao
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          ${tipo ?? null}::text IS NULL
          OR tipo = ${tipo ?? null}
        )
        AND (
          ${incluirArquivadas}::boolean
          OR arquivada_em IS NULL
        )
      ORDER BY
        tipo,
        lower(nome)
    `;

    return linhas.map(classificacao);
  });
}

/**
 * @param {string} tenantId
 * @param {{ tipo: string, nome: string }} dados
 * @returns {Promise<ReturnType<typeof classificacao> | null>} `null`: nome repetido no tipo
 */
export function criarClassificacao(tenantId, { tipo, nome }) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      INSERT INTO
        modulo_financeiro.fin_classificacao (tenant_id, tipo, nome)
      VALUES
        (${tenantId}::uuid, ${tipo}, ${nome})
      ON CONFLICT DO NOTHING
      RETURNING
        ${COLUNAS_DA_CLASSIFICACAO}
    `;

    return linha ? classificacao(linha) : null;
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome?: string, arquivada?: boolean }} dados
 * @returns {Promise<{ classificacao?: ReturnType<typeof classificacao>, conflito?: boolean } | null>}
 */
export function editarClassificacao(tenantId, id, { nome, arquivada }) {
  return conflitoSeRepetido(
    () =>
      getTenantClient(tenantId, async (tx) => {
        const [linha] = await tx.$queryRaw`
          UPDATE modulo_financeiro.fin_classificacao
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
            ${COLUNAS_DA_CLASSIFICACAO}
        `;

        return linha ? { classificacao: classificacao(linha) } : null;
      }),
    CONFLITO,
  );
}

/** @param {Record<string, any>} linha */
const profissional = (linha) => ({
  id: linha.id,
  nome: linha.nome,
  usuarioId: linha.usuario_id,
  especialidade: linha.especialidade_id
    ? { id: linha.especialidade_id, nome: linha.especialidade_nome }
    : null,
  arquivado: linha.arquivado_em !== null,
});

/**
 * @param {string} tenantId
 * @param {{ id?: string, incluirArquivados?: boolean }} filtro
 */
export function listarProfissionais(tenantId, { id, incluirArquivados = false }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        p.id,
        p.nome,
        p.usuario_id,
        p.especialidade_id,
        e.nome AS especialidade_nome,
        p.arquivado_em
      FROM
        modulo_financeiro.fin_profissional p
        LEFT JOIN modulo_financeiro.fin_classificacao e ON e.tenant_id = p.tenant_id
        AND e.id = p.especialidade_id
      WHERE
        p.tenant_id = ${tenantId}::uuid
        AND (
          ${id ?? null}::uuid IS NULL
          OR p.id = ${id ?? null}::uuid
        )
        AND (
          ${incluirArquivados}::boolean
          OR p.arquivado_em IS NULL
        )
      ORDER BY
        lower(p.nome)
    `;

    return linhas.map(profissional);
  });
}

/** @param {string} tenantId @param {string} usuarioId */
export function existeUsuario(tenantId, usuarioId) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      SELECT
        1
      FROM
        public.usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${usuarioId}::uuid
    `;

    return Boolean(linha);
  });
}

/**
 * @param {string} tenantId
 * @param {{ nome: string, usuarioId?: string | null, especialidadeId?: string | null }} dados
 * @returns {Promise<string | null>} `null`: nome ou usuário repetido
 */
export function criarProfissional(tenantId, { nome, usuarioId, especialidadeId }) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      INSERT INTO
        modulo_financeiro.fin_profissional (tenant_id, nome, usuario_id, especialidade_id)
      VALUES
        (${tenantId}::uuid, ${nome}, ${usuarioId ?? null}::uuid, ${especialidadeId ?? null}::uuid)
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
 * @param {{ nome?: string, usuarioId?: string | null, especialidadeId?: string | null,
 *   arquivado?: boolean }} dados `undefined` não muda; `null` apaga o vínculo
 * @returns {Promise<{ id?: string, conflito?: boolean } | null>}
 */
export function editarProfissional(tenantId, id, { nome, usuarioId, especialidadeId, arquivado }) {
  const sets = [Prisma.sql`updated_at = now()`];

  if (nome !== undefined) {
    sets.push(Prisma.sql`nome = ${nome}`);
  }

  if (usuarioId !== undefined) {
    sets.push(Prisma.sql`usuario_id = ${usuarioId}::uuid`);
  }

  if (especialidadeId !== undefined) {
    sets.push(Prisma.sql`especialidade_id = ${especialidadeId}::uuid`);
  }

  if (arquivado !== undefined) {
    sets.push(
      arquivado
        ? Prisma.sql`arquivado_em = COALESCE(arquivado_em, now())`
        : Prisma.sql`arquivado_em = NULL`,
    );
  }

  return conflitoSeRepetido(
    () =>
      getTenantClient(tenantId, async (tx) => {
        const [linha] = await tx.$queryRaw`
          UPDATE modulo_financeiro.fin_profissional
          SET
            ${Prisma.join(sets, ', ')}
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ${id}::uuid
          RETURNING
            id
        `;

        return linha ? { id: linha.id } : null;
      }),
    CONFLITO,
  );
}

/**
 * O nome de cada cadastro ativo pedido (os que faltam no mapa não existem no tenant ou estão
 * arquivados). `categorias`: só as de receita.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ profissionais?: string[], especialidades?: string[], convenios?: string[],
 *   categorias?: string[] }} ids
 * @returns {Promise<Map<string, string>>}
 */
export async function nomesAtivos(
  tx,
  tenantId,
  { profissionais = [], especialidades = [], convenios = [], categorias = [] },
) {
  const linhas = await tx.$queryRaw`
    SELECT
      id,
      nome
    FROM
      modulo_financeiro.fin_profissional
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ANY (${profissionais}::UUID[])
      AND arquivado_em IS NULL
    UNION ALL
    SELECT
      id,
      nome
    FROM
      modulo_financeiro.fin_classificacao
    WHERE
      tenant_id = ${tenantId}::uuid
      AND arquivada_em IS NULL
      AND (
        (
          tipo = 'especialidade'
          AND id = ANY (${especialidades}::UUID[])
        )
        OR (
          tipo = 'convenio'
          AND id = ANY (${convenios}::UUID[])
        )
      )
    UNION ALL
    SELECT
      id,
      nome
    FROM
      modulo_financeiro.fin_categoria
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ANY (${categorias}::UUID[])
      AND tipo = 'receita'
      AND arquivada_em IS NULL
  `;

  return new Map(linhas.map(({ id, nome }) => [id, nome]));
}

/** @param {string} tenantId @param {Parameters<typeof nomesAtivos>[2]} ids */
export const buscarNomesAtivos = (tenantId, ids) =>
  getTenantClient(tenantId, (tx) => nomesAtivos(tx, tenantId, ids));

/**
 * A conta de uma baixa como o cálculo precisa: valor, custo, parcela, as pessoas marcadas (com a
 * especialidade de agora) e as outras baixas ativas. `null` se a conta não gera comissão. O
 * lançamento já está travado por quem dá a baixa.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ lancamentoId: string, id: string }} baixa
 */
export async function contaDaComissao(tx, tenantId, { lancamentoId, id }) {
  const [conta] = await tx.$queryRaw`
    SELECT
      l.descricao,
      l.valor_centavos,
      l.categoria_id,
      l.comissao,
      l.ordem,
      s.tipo AS serie_tipo,
      s.total_parcelas
    FROM
      modulo_financeiro.fin_lancamento l
      LEFT JOIN modulo_financeiro.fin_serie s ON s.tenant_id = l.tenant_id
      AND s.id = l.serie_id
    WHERE
      l.tenant_id = ${tenantId}::uuid
      AND l.id = ${lancamentoId}::uuid
      AND l.comissao IS NOT NULL
  `;

  if (!conta) {
    return null;
  }

  const marcados = conta.comissao.profissionais;
  const cadastros = await tx.$queryRaw`
    SELECT
      id,
      nome,
      especialidade_id
    FROM
      modulo_financeiro.fin_profissional
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ANY (${marcados.map((marcado) => marcado.id)}::UUID[])
  `;
  const anteriores = await tx.$queryRaw`
    SELECT
      forma,
      valor_centavos,
      desconto_centavos
    FROM
      modulo_financeiro.fin_baixa
    WHERE
      tenant_id = ${tenantId}::uuid
      AND lancamento_id = ${lancamentoId}::uuid
      AND id <> ${id}::uuid
      AND estornada_em IS NULL
  `;

  return {
    descricao: conta.descricao,
    categoriaId: conta.categoria_id,
    convenioId: conta.comissao.convenioId,
    conta: {
      valorCentavos: Number(conta.valor_centavos),
      custoCentavos: conta.comissao.custoCentavos,
      parcela:
        conta.serie_tipo === TIPOS_DE_SERIE.PARCELAMENTO
          ? { ordem: conta.ordem, total: conta.total_parcelas }
          : null,
    },
    profissionais: cadastros.map((cadastro) => ({
      id: cadastro.id,
      nome: cadastro.nome,
      especialidadeId: cadastro.especialidade_id,
      parte: marcados.find((marcado) => marcado.id === cadastro.id).parte,
    })),
    anteriores: anteriores.map((anterior) => ({
      forma: anterior.forma,
      valorCentavos: Number(anterior.valor_centavos),
      descontoCentavos: Number(anterior.desconto_centavos),
    })),
  };
}

/** @param {string} texto */
const aparar = (texto) => Array.from(texto).slice(0, LIMITES.DESCRICAO).join('');

/**
 * Grava a comissão e a conta a pagar dela, na categoria padrão (mesmo arquivada: o cliente está
 * pagando, e a baixa dele não pode falhar por isso).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ baixaId: string, profissional: { id: string, nome: string }, regraVersaoId: string,
 *   valorCentavos: number, vencimento: string, descricao: string, calculo: object,
 *   criadoPor: string }} comissao
 */
export async function inserirComissao(tx, tenantId, comissao) {
  const [lancamento] = await tx.$queryRaw`
    INSERT INTO
      modulo_financeiro.fin_lancamento (
        tenant_id,
        natureza,
        descricao,
        valor_centavos,
        vencimento,
        categoria_id,
        contraparte,
        criado_por
      )
    SELECT
      ${tenantId}::uuid,
      ${NATUREZAS.PAGAR},
      ${aparar(`Comissão — ${comissao.profissional.nome} — ${comissao.descricao}`)},
      ${comissao.valorCentavos}::bigint,
      ${comissao.vencimento}::date,
      c.id,
      ${comissao.profissional.nome},
      ${comissao.criadoPor}::uuid
    FROM
      modulo_financeiro.fin_categoria c
    WHERE
      c.tenant_id = ${tenantId}::uuid
      AND c.chave_padrao = ${COMISSAO.CATEGORIA_CHAVE}
    RETURNING
      id
  `;

  if (!lancamento) {
    throw new Error(
      `Categoria padrão "${COMISSAO.CATEGORIA_CHAVE}" ausente: rode o reconcile do financeiro`,
    );
  }

  await gravarComissao(tx, tenantId, comissao, {
    lancamentoId: lancamento.id,
    estado: ESTADOS_DA_COMISSAO.GERADA,
  });
}

/**
 * @typedef {{ baixaId: string, profissional: { id: string }, regraVersaoId: string,
 *   valorCentavos: number, calculo: object }} DadosDaComissao
 */

/**
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {DadosDaComissao} comissao
 * @param {{ lancamentoId?: string, estado: string, excedente?: boolean }} como
 */
async function gravarComissao(tx, tenantId, comissao, { lancamentoId, estado, excedente = false }) {
  await tx.$executeRaw`
    INSERT INTO
      modulo_financeiro.fin_comissao (
        tenant_id,
        baixa_id,
        lancamento_id,
        profissional_id,
        regra_versao_id,
        valor_centavos,
        calculo,
        estado,
        excedente
      )
    VALUES
      (
        ${tenantId}::uuid,
        ${comissao.baixaId}::uuid,
        ${lancamentoId ?? null}::uuid,
        ${comissao.profissional.id}::uuid,
        ${comissao.regraVersaoId}::uuid,
        ${comissao.valorCentavos}::bigint,
        ${JSON.stringify(comissao.calculo)}::jsonb,
        ${estado},
        ${excedente}
      )
  `;
}

/**
 * A pendência do que as baixas anteriores geraram a mais. Sem conta a pagar: a da comissão
 * original não muda.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {DadosDaComissao} comissao
 */
export const inserirExcedente = (tx, tenantId, comissao) =>
  gravarComissao(tx, tenantId, comissao, { estado: ESTADOS_DA_COMISSAO.PENDENTE, excedente: true });

/**
 * Quanto a pessoa tem de comissão gerada nesta conta, menos os excedentes de outras baixas ativas.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ lancamentoId: string, profissionalId: string, baixaId: string }} de `lancamentoId`: a
 *   conta a receber
 */
export async function comissaoGerada(tx, tenantId, { lancamentoId, profissionalId, baixaId }) {
  const [{ total }] = await tx.$queryRaw`
    SELECT
      COALESCE(
        sum(
          CASE
            WHEN c.excedente THEN - c.valor_centavos
            ELSE c.valor_centavos
          END
        ),
        0
      ) AS total
    FROM
      modulo_financeiro.fin_comissao c
      JOIN modulo_financeiro.fin_baixa b ON b.tenant_id = c.tenant_id
      AND b.id = c.baixa_id
    WHERE
      c.tenant_id = ${tenantId}::uuid
      AND b.lancamento_id = ${lancamentoId}::uuid
      AND b.id <> ${baixaId}::uuid
      AND b.estornada_em IS NULL
      AND c.profissional_id = ${profissionalId}::uuid
      AND c.estado <> ${ESTADOS_DA_COMISSAO.CANCELADA}
  `;

  return Math.max(Number(total), 0);
}

/**
 * Os excedentes ainda pendentes de uma conta a receber, com a versão da regra que os calculou.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} lancamentoId
 */
export async function excedentesPendentes(tx, tenantId, lancamentoId) {
  const linhas = await tx.$queryRaw`
    SELECT
      c.id,
      c.baixa_id,
      c.profissional_id,
      c.calculo,
      v.dados AS regra,
      b.estornada_em
    FROM
      modulo_financeiro.fin_comissao c
      JOIN modulo_financeiro.fin_baixa b ON b.tenant_id = c.tenant_id
      AND b.id = c.baixa_id
      JOIN public.regra_tenant_versao v ON v.tenant_id = c.tenant_id
      AND v.id = c.regra_versao_id
    WHERE
      c.tenant_id = ${tenantId}::uuid
      AND b.lancamento_id = ${lancamentoId}::uuid
      AND c.excedente
      AND c.estado = ${ESTADOS_DA_COMISSAO.PENDENTE}
  `;

  return linhas.map((linha) => ({
    id: linha.id,
    baixaId: linha.baixa_id,
    profissionalId: linha.profissional_id,
    calculo: linha.calculo,
    regra: linha.regra,
    estornada: linha.estornada_em !== null,
  }));
}

/**
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} id
 * @param {number} valorCentavos zero cancela (o valor antigo fica no histórico)
 */
export async function ajustarExcedente(tx, tenantId, id, valorCentavos) {
  await tx.$executeRaw`
    UPDATE modulo_financeiro.fin_comissao
    SET
      valor_centavos = COALESCE(NULLIF(${valorCentavos}::bigint, 0), valor_centavos),
      estado = CASE
        WHEN ${valorCentavos}::bigint = 0 THEN ${ESTADOS_DA_COMISSAO.CANCELADA}
        ELSE estado
      END,
      updated_at = now()
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${id}::uuid
      AND estado = ${ESTADOS_DA_COMISSAO.PENDENTE}
  `;
}

/**
 * Depois do estorno de uma baixa: a comissão que ela gerou é cancelada (e a conta a pagar vai
 * para a lixeira) se não tem pagamento, ou fica pendente se tem, ainda que em parte. Se a baixa
 * estornada era o último pagamento de uma comissão pendente ou resolvida, a comissão é cancelada.
 *
 * A conta de origem já está travada; aqui se travam as contas a pagar, e só depois (outro
 * comando) se olha se há pagamento, para enxergar o que outra transação gravou nesse meio tempo.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ baixaId: string, lancamentoId: string }} estorno
 */
export async function acertarComissoes(tx, tenantId, { baixaId, lancamentoId }) {
  const afetadas = Prisma.sql`
    c.tenant_id = ${tenantId}::uuid
    AND (
      (
        c.baixa_id = ${baixaId}::uuid
        AND c.estado = ${ESTADOS_DA_COMISSAO.GERADA}
      )
      OR (
        c.lancamento_id = ${lancamentoId}::uuid
        AND c.estado IN (${ESTADOS_DA_COMISSAO.PENDENTE}, ${ESTADOS_DA_COMISSAO.RESOLVIDA})
      )
    )
  `;

  await tx.$queryRaw`
    SELECT
      l.id
    FROM
      modulo_financeiro.fin_lancamento l
    WHERE
      l.tenant_id = ${tenantId}::uuid
      AND l.id IN (
        SELECT
          c.lancamento_id
        FROM
          modulo_financeiro.fin_comissao c
        WHERE
          ${afetadas}
      )
    ORDER BY
      l.id
    FOR UPDATE
  `;

  await tx.$executeRaw`
    WITH
      acertadas AS (
        UPDATE modulo_financeiro.fin_comissao c
        SET
          estado = CASE
            WHEN EXISTS (
              SELECT
                1
              FROM
                modulo_financeiro.fin_baixa b
              WHERE
                b.tenant_id = c.tenant_id
                AND b.lancamento_id = c.lancamento_id
                AND b.estornada_em IS NULL
            ) THEN CASE
              WHEN c.estado = ${ESTADOS_DA_COMISSAO.RESOLVIDA} THEN c.estado
              ELSE ${ESTADOS_DA_COMISSAO.PENDENTE}
            END
            ELSE ${ESTADOS_DA_COMISSAO.CANCELADA}
          END,
          updated_at = now()
        WHERE
          ${afetadas}
        RETURNING
          c.lancamento_id,
          c.estado
      )
    UPDATE modulo_financeiro.fin_lancamento l
    SET
      excluido_em = COALESCE(l.excluido_em, now()),
      updated_at = now()
    FROM
      acertadas
    WHERE
      l.tenant_id = ${tenantId}::uuid
      AND l.id = acertadas.lancamento_id
      AND acertadas.estado = ${ESTADOS_DA_COMISSAO.CANCELADA}
  `;
}

/**
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} lancamentoId a conta a pagar
 */
export async function comissaoCancelada(tx, tenantId, lancamentoId) {
  const [linha] = await tx.$queryRaw`
    SELECT
      1
    FROM
      modulo_financeiro.fin_comissao
    WHERE
      tenant_id = ${tenantId}::uuid
      AND lancamento_id = ${lancamentoId}::uuid
      AND estado = ${ESTADOS_DA_COMISSAO.CANCELADA}
  `;

  return Boolean(linha);
}

/**
 * @typedef {{ id?: string, baixaId?: string, origemId?: string, profissionalId?: string,
 *   estado?: string, page?: number, perPage?: number }} FiltroDeComissoes `origemId`: a conta a
 *   receber
 */

/**
 * As comissões, da mais nova para a mais antiga. Sem `perPage`, todas.
 *
 * @param {string} tenantId
 * @param {FiltroDeComissoes} filtro
 */
export function listarComissoes(
  tenantId,
  { id, baixaId, origemId, profissionalId, estado, page = 1, perPage },
) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        c.id,
        c.estado,
        c.excedente,
        c.valor_centavos,
        c.baixa_id,
        c.lancamento_id,
        c.observacao,
        c.resolvida_em,
        c.created_at,
        p.id AS profissional_id,
        p.nome AS profissional_nome,
        r.id AS regra_id,
        r.nome AS regra_nome,
        v.versao AS regra_versao,
        origem.id AS origem_id,
        origem.descricao AS origem_descricao,
        to_char(pagar.vencimento, 'YYYY-MM-DD') AS vencimento,
        count(*) OVER () AS total
      FROM
        modulo_financeiro.fin_comissao c
        JOIN modulo_financeiro.fin_profissional p ON p.tenant_id = c.tenant_id
        AND p.id = c.profissional_id
        JOIN public.regra_tenant_versao v ON v.tenant_id = c.tenant_id
        AND v.id = c.regra_versao_id
        JOIN public.regra_tenant r ON r.tenant_id = v.tenant_id
        AND r.id = v.regra_id
        LEFT JOIN modulo_financeiro.fin_baixa b ON b.tenant_id = c.tenant_id
        AND b.id = c.baixa_id
        LEFT JOIN modulo_financeiro.fin_lancamento origem ON origem.tenant_id = c.tenant_id
        AND origem.id = b.lancamento_id
        LEFT JOIN modulo_financeiro.fin_lancamento pagar ON pagar.tenant_id = c.tenant_id
        AND pagar.id = c.lancamento_id
      WHERE
        c.tenant_id = ${tenantId}::uuid
        AND (
          ${id ?? null}::uuid IS NULL
          OR c.id = ${id ?? null}::uuid
        )
        AND (
          ${baixaId ?? null}::uuid IS NULL
          OR c.baixa_id = ${baixaId ?? null}::uuid
        )
        AND (
          ${origemId ?? null}::uuid IS NULL
          OR b.lancamento_id = ${origemId ?? null}::uuid
        )
        AND (
          ${profissionalId ?? null}::uuid IS NULL
          OR c.profissional_id = ${profissionalId ?? null}::uuid
        )
        AND (
          ${estado ?? null}::text IS NULL
          OR c.estado = ${estado ?? null}
        )
      ORDER BY
        c.created_at DESC,
        c.id
      LIMIT
        ${perPage ?? null}::bigint
      OFFSET
        ${(page - 1) * (perPage ?? 0)}::bigint
    `;

    return {
      total: Number(linhas[0]?.total ?? 0),
      itens: linhas.map((linha) => ({
        id: linha.id,
        estado: linha.estado,
        excedente: linha.excedente,
        valorCentavos: Number(linha.valor_centavos),
        profissional: { id: linha.profissional_id, nome: linha.profissional_nome },
        regra: { id: linha.regra_id, nome: linha.regra_nome, versao: linha.regra_versao },
        baixaId: linha.baixa_id,
        origem: linha.origem_id
          ? { lancamentoId: linha.origem_id, descricao: linha.origem_descricao }
          : null,
        // A conta a pagar; `null` no excedente e depois que a lixeira a apaga de vez.
        lancamentoId: linha.lancamento_id,
        vencimento: linha.vencimento,
        observacao: linha.observacao,
        resolvidaEm: linha.resolvida_em,
        criadaEm: linha.created_at,
      })),
    };
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ usuarioId: string, observacao: string | null }} dados
 * @returns {Promise<boolean>} `false`: não existe ou não está pendente
 */
export function resolverComissao(tenantId, id, { usuarioId, observacao }) {
  return getTenantClient(tenantId, async (tx) => {
    const resolvidas = await tx.$executeRaw`
      UPDATE modulo_financeiro.fin_comissao
      SET
        estado = ${ESTADOS_DA_COMISSAO.RESOLVIDA},
        observacao = ${observacao},
        resolvida_em = now(),
        resolvida_por = ${usuarioId}::uuid,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND estado = ${ESTADOS_DA_COMISSAO.PENDENTE}
    `;

    return resolvidas > 0;
  });
}
