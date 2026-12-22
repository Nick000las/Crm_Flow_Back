/**
 * @file Persistência dos lançamentos e séries do financeiro (M7.1): leitura com o que as baixas
 * ativas abateram, criação em lote, edição de uma ocorrência ou de "esta e as próximas", lixeira,
 * geração das ocorrências pelo job, purga e troca de pessoa mesclada.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { CHAVES_DO_OUTRO } from '../constants.js';
import { comissaoCancelada } from './comissao.repository.js';

/** @param {unknown} valor */
const numero = (valor) => (valor === null || valor === undefined ? null : Number(valor));

/** Lançamento com categoria, série e o abatido pelas baixas ativas (valor + desconto). */
const SELECAO = Prisma.sql`
  SELECT
    l.id,
    l.natureza,
    l.descricao,
    l.valor_centavos,
    to_char(l.vencimento, 'YYYY-MM-DD') AS vencimento,
    l.categoria_id,
    c.nome AS categoria_nome,
    l.categoria_detalhe,
    l.pessoa_id,
    l.contraparte,
    l.observacao,
    CASE
      WHEN l.comissao IS NOT NULL THEN jsonb_build_object(
        'custoCentavos',
        l.comissao -> 'custoCentavos',
        'convenio',
        (
          SELECT
            jsonb_build_object('id', k.id, 'nome', k.nome)
          FROM
            modulo_financeiro.fin_classificacao k
          WHERE
            k.tenant_id = l.tenant_id
            AND k.id = (l.comissao ->> 'convenioId')::uuid
        ),
        'profissionais',
        (
          SELECT
            jsonb_agg(
              jsonb_build_object('id', p.id, 'nome', p.nome, 'parte', m.item -> 'parte')
              ORDER BY
                m.posicao
            )
          FROM
            jsonb_array_elements(l.comissao -> 'profissionais') WITH ORDINALITY AS m (item, posicao)
            JOIN modulo_financeiro.fin_profissional p ON p.tenant_id = l.tenant_id
            AND p.id = (m.item ->> 'id')::uuid
        )
      )
    END AS comissao,
    l.serie_id,
    l.ordem,
    s.tipo AS serie_tipo,
    s.frequencia AS serie_frequencia,
    s.total_parcelas AS serie_total_parcelas,
    l.excluido_em,
    l.created_at,
    COALESCE(b.abatido, 0) AS abatido_centavos,
    COALESCE(b.ativas, 0) AS baixas_ativas
  FROM
    modulo_financeiro.fin_lancamento l
    JOIN modulo_financeiro.fin_categoria c ON c.tenant_id = l.tenant_id
    AND c.id = l.categoria_id
    LEFT JOIN modulo_financeiro.fin_serie s ON s.tenant_id = l.tenant_id
    AND s.id = l.serie_id
    LEFT JOIN LATERAL (
      SELECT
        sum(valor_centavos + desconto_centavos) AS abatido,
        count(*) AS ativas
      FROM
        modulo_financeiro.fin_baixa
      WHERE
        tenant_id = l.tenant_id
        AND lancamento_id = l.id
        AND estornada_em IS NULL
    ) b ON TRUE
`;

/** @param {Record<string, any>} linha */
function lancamento(linha) {
  return {
    id: linha.id,
    natureza: linha.natureza,
    descricao: linha.descricao,
    valorCentavos: numero(linha.valor_centavos),
    vencimento: linha.vencimento,
    categoria: { id: linha.categoria_id, nome: linha.categoria_nome },
    categoriaDetalhe: linha.categoria_detalhe,
    pessoaId: linha.pessoa_id,
    contraparte: linha.contraparte,
    observacao: linha.observacao,
    // Quem recebe pela conta (M7.4), com o custo e o convênio; `null`: não gera comissão.
    comissao: linha.comissao,
    serie: linha.serie_id
      ? {
          id: linha.serie_id,
          tipo: linha.serie_tipo,
          frequencia: linha.serie_frequencia,
          ordem: linha.ordem,
          totalParcelas: linha.serie_total_parcelas,
        }
      : null,
    abatidoCentavos: numero(linha.abatido_centavos),
    baixasAtivas: numero(linha.baixas_ativas),
    excluidoEm: linha.excluido_em,
    criadoEm: linha.created_at,
  };
}

/**
 * @typedef {ReturnType<typeof lancamento>} LinhaDeLancamento
 */

/**
 * @param {string} tenantId
 * @param {string[]} ids
 * @returns {Promise<LinhaDeLancamento[]>} na ordem de vencimento e da série
 */
export function buscarLancamentos(tenantId, ids) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      ${SELECAO}
      WHERE l.tenant_id = ${tenantId}::uuid AND l.id = ANY(${ids}::uuid[])
      ORDER BY l.vencimento, l.ordem NULLS FIRST, l.created_at, l.id
    `;

    return linhas.map(lancamento);
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<LinhaDeLancamento | null>}
 */
export async function buscarLancamento(tenantId, id) {
  const [linha] = await buscarLancamentos(tenantId, [id]);

  return linha ?? null;
}

/**
 * @typedef {{
 *   natureza?: string, status?: string, vencimentoDe?: string, vencimentoAte?: string,
 *   categoriaId?: string, pessoaId?: string, busca?: string, lixeira?: boolean,
 *   page: number, perPage: number,
 * }} FiltroDeLancamentos
 */

/**
 * Lista paginada. Fora da lixeira, por vencimento; na lixeira, os excluídos por último primeiro.
 * O status é calculado do abatido: "atrasado" é saldo em aberto com vencimento antes de `hoje`.
 *
 * @param {string} tenantId
 * @param {FiltroDeLancamentos} filtro
 * @param {string} hoje
 * @returns {Promise<{ itens: LinhaDeLancamento[], total: number }>}
 */
export function listarLancamentos(tenantId, filtro, hoje) {
  const condicoes = [
    Prisma.sql`l.tenant_id = ${tenantId}::uuid`,
    filtro.lixeira ? Prisma.sql`l.excluido_em IS NOT NULL` : Prisma.sql`l.excluido_em IS NULL`,
  ];

  if (filtro.natureza) {
    condicoes.push(Prisma.sql`l.natureza = ${filtro.natureza}`);
  }

  if (filtro.vencimentoDe) {
    condicoes.push(Prisma.sql`l.vencimento >= ${filtro.vencimentoDe}::date`);
  }

  if (filtro.vencimentoAte) {
    condicoes.push(Prisma.sql`l.vencimento <= ${filtro.vencimentoAte}::date`);
  }

  if (filtro.categoriaId) {
    condicoes.push(Prisma.sql`l.categoria_id = ${filtro.categoriaId}::uuid`);
  }

  if (filtro.pessoaId) {
    condicoes.push(Prisma.sql`l.pessoa_id = ${filtro.pessoaId}::uuid`);
  }

  if (filtro.busca) {
    const termo = filtro.busca.toLowerCase();

    condicoes.push(
      Prisma.sql`(strpos(lower(l.descricao), ${termo}) > 0 OR strpos(lower(COALESCE(l.contraparte, '')), ${termo}) > 0)`,
    );
  }

  const status = {
    aberto: Prisma.sql`abatido_centavos = 0`,
    parcial: Prisma.sql`abatido_centavos > 0 AND abatido_centavos < valor_centavos`,
    quitado: Prisma.sql`abatido_centavos >= valor_centavos`,
    atrasado: Prisma.sql`abatido_centavos < valor_centavos AND vencimento < ${hoje}`,
  }[filtro.status ?? ''];

  const ordem = filtro.lixeira
    ? Prisma.sql`excluido_em DESC, id`
    : Prisma.sql`vencimento, ordem NULLS FIRST, created_at, id`;
  const deslocamento = (filtro.page - 1) * filtro.perPage;

  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH
        base AS (
          ${SELECAO}
          WHERE
            ${Prisma.join(condicoes, ' AND ')}
        )
      SELECT
        *,
        count(*) OVER () AS total
      FROM
        base
      WHERE
        ${status ?? Prisma.sql`TRUE`}
      ORDER BY
        ${ordem}
      LIMIT
        ${filtro.perPage}
      OFFSET
        ${deslocamento}
    `;

    return { itens: linhas.map(lancamento), total: numero(linhas[0]?.total) ?? 0 };
  });
}

/**
 * @typedef {{
 *   descricao: string, categoriaId: string, categoriaDetalhe: string | null,
 *   pessoaId: string | null, contraparte: string | null, observacao: string | null,
 * }} CamposDescritivos
 */

/**
 * Cria a série (se houver) e as ocorrências numa transação.
 *
 * @param {string} tenantId
 * @param {{
 *   natureza: string, campos: CamposDescritivos, criadoPor: string,
 *   serie: null | {
 *     tipo: string, frequencia: string, ancora: string, totalParcelas: number | null,
 *     termino: string | null, valorCentavos: number, comissao: string | null,
 *   },
 *   ocorrencias: { ordem: number | null, vencimento: string, valorCentavos: number,
 *     comissao: string | null }[],
 * }} dados
 * @returns {Promise<string[]>} ids criados, na ordem
 */
export function criarLancamentos(tenantId, { natureza, campos, criadoPor, serie, ocorrencias }) {
  return getTenantClient(tenantId, async (tx) => {
    let serieId = null;

    if (serie) {
      const [linha] = await tx.$queryRaw`
        INSERT INTO
          modulo_financeiro.fin_serie (
            tenant_id,
            tipo,
            frequencia,
            ancora,
            total_parcelas,
            termino,
            natureza,
            descricao,
            valor_centavos,
            categoria_id,
            categoria_detalhe,
            pessoa_id,
            contraparte,
            observacao,
            comissao,
            criado_por
          )
        VALUES
          (
            ${tenantId}::uuid,
            ${serie.tipo},
            ${serie.frequencia},
            ${serie.ancora}::date,
            ${serie.totalParcelas}::int,
            ${serie.termino}::date,
            ${natureza},
            ${campos.descricao},
            ${serie.valorCentavos}::bigint,
            ${campos.categoriaId}::uuid,
            ${campos.categoriaDetalhe},
            ${campos.pessoaId}::uuid,
            ${campos.contraparte},
            ${campos.observacao},
            ${serie.comissao}::jsonb,
            ${criadoPor}::uuid
          )
        RETURNING
          id
      `;

      serieId = linha.id;
    }

    const linhas = await tx.$queryRaw`
      INSERT INTO
        modulo_financeiro.fin_lancamento (
          tenant_id,
          natureza,
          descricao,
          valor_centavos,
          vencimento,
          categoria_id,
          categoria_detalhe,
          pessoa_id,
          contraparte,
          observacao,
          comissao,
          serie_id,
          ordem,
          criado_por
        )
      SELECT
        ${tenantId}::uuid,
        ${natureza},
        ${campos.descricao},
        t.valor,
        t.vencimento,
        ${campos.categoriaId}::uuid,
        ${campos.categoriaDetalhe},
        ${campos.pessoaId}::uuid,
        ${campos.contraparte},
        ${campos.observacao},
        t.comissao::jsonb,
        ${serieId}::uuid,
        t.ordem,
        ${criadoPor}::uuid
      FROM
        unnest(${ocorrencias.map((item) => item.ordem)}::INT[], ${ocorrencias.map((item) => item.vencimento)}::date[], ${ocorrencias.map((item) => item.valorCentavos)}::BIGINT[], ${ocorrencias.map((item) => item.comissao)}::TEXT[]) WITH ORDINALITY AS t (ordem, vencimento, valor, comissao, posicao)
      ORDER BY
        t.posicao
      RETURNING
        id
    `;

    if (serieId) {
      await marcarUltimaOrdem(tx, tenantId, serieId, ocorrencias);
    }

    return linhas.map((linha) => linha.id);
  });
}

/**
 * As ocorrências da série da ordem `aPartirDe` em diante, fora da lixeira, com as baixas ativas.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ id: string, aPartirDe: number }} serie
 * @returns {Promise<Ocorrencia[]>}
 */
async function ocorrenciasDaSerie(tx, tenantId, { id: serieId, aPartirDe }) {
  const linhas = await tx.$queryRaw`
    SELECT
      l.id,
      l.ordem,
      (
        SELECT
          count(*)
        FROM
          modulo_financeiro.fin_baixa b
        WHERE
          b.tenant_id = l.tenant_id
          AND b.lancamento_id = l.id
          AND b.estornada_em IS NULL
      ) AS baixas_ativas
    FROM
      modulo_financeiro.fin_lancamento l
    WHERE
      l.tenant_id = ${tenantId}::uuid
      AND l.serie_id = ${serieId}::uuid
      AND l.ordem >= ${aPartirDe}::int
      AND l.excluido_em IS NULL
    ORDER BY
      l.ordem
  `;

  return linhas.map((linha) => ({
    id: linha.id,
    ordem: linha.ordem,
    baixasAtivas: numero(linha.baixas_ativas),
  }));
}

/**
 * Trava as séries (em ordem de id). A ordem das travas é sempre série antes de lançamento, em
 * todo caminho que mexe nos dois (edição, exclusão, job de recorrência e troca de pessoa), para
 * duas transações nunca se travarem em cruz.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {import('@prisma/client').Prisma.Sql} filtro
 */
function travarSeries(tx, tenantId, filtro) {
  return tx.$queryRaw`
    SELECT
      id
    FROM
      modulo_financeiro.fin_serie
    WHERE
      tenant_id = ${tenantId}::uuid
      AND ${filtro}
    ORDER BY
      id
    FOR NO KEY UPDATE
  `;
}

/**
 * Trava os lançamentos (em ordem de id, para duas transações nunca se travarem em cruz). O
 * comando seguinte da transação já enxerga a baixa que outra transação gravou enquanto este
 * esperava: a checagem "sem baixa ativa" tem de vir depois, num comando à parte.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string[]} ids
 */
function travarLancamentos(tx, tenantId, ids) {
  return travarLancamentosOnde(tx, tenantId, Prisma.sql`id = ANY (${ids}::UUID[])`);
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {import('@prisma/client').Prisma.Sql} filtro
 * @returns {Promise<{ id: string }[]>}
 */
function travarLancamentosOnde(tx, tenantId, filtro) {
  return tx.$queryRaw`
    SELECT
      id
    FROM
      modulo_financeiro.fin_lancamento
    WHERE
      tenant_id = ${tenantId}::uuid
      AND ${filtro}
    ORDER BY
      id
    FOR UPDATE
  `;
}

/** Colunas que a edição aceita, com o nome no banco e o tipo do parâmetro. */
const COLUNAS_EDITAVEIS = Object.freeze([
  ['descricao', 'descricao', 'text'],
  ['categoriaId', 'categoria_id', 'uuid'],
  ['pessoaId', 'pessoa_id', 'uuid'],
  ['contraparte', 'contraparte', 'text'],
  ['observacao', 'observacao', 'text'],
  ['valorCentavos', 'valor_centavos', 'bigint'],
  ['comissao', 'comissao', 'jsonb'],
]);

/**
 * As atribuições do `UPDATE`. O texto livre da categoria vale linha a linha: só fica onde a
 * categoria final (a nova, ou a que a linha já tem) é a "Outro". Em "esta e as próximas", uma
 * ocorrência que a edição "esta" pôs em outra categoria não recebe o texto.
 *
 * @param {Record<string, unknown>} campos
 * @param {import('@prisma/client').Prisma.Sql} tabela o alias ou o nome da tabela do `UPDATE`
 */
function atribuicoes(campos, tabela) {
  const sets = COLUNAS_EDITAVEIS.filter(([chave]) => campos[chave] !== undefined).map(
    ([chave, coluna, tipo]) =>
      Prisma.sql`${Prisma.raw(coluna)} = CAST(${campos[chave]} AS ${Prisma.raw(tipo)})`,
  );

  if (campos.categoriaDetalhe !== undefined) {
    const categoriaFinal =
      campos.categoriaId === undefined
        ? Prisma.sql`${tabela}.categoria_id`
        : Prisma.sql`${campos.categoriaId}::uuid`;

    sets.push(Prisma.sql`
      categoria_detalhe = CASE
        WHEN EXISTS (
          SELECT
            1
          FROM
            modulo_financeiro.fin_categoria outro
          WHERE
            outro.tenant_id = ${tabela}.tenant_id
            AND outro.id = ${categoriaFinal}
            AND outro.chave_padrao = ANY (${CHAVES_DO_OUTRO}::TEXT[])
        ) THEN CAST(${campos.categoriaDetalhe} AS text)
        ELSE NULL
      END
    `);
  }

  return sets;
}

/**
 * @typedef {{ id: string, ordem: number, baixasAtivas: number }} Ocorrencia
 * @typedef {{ ids: string[], vencimentos?: Map<string, string> }} Alvos
 */

/**
 * Aplica a edição às ocorrências, numa transação. Com `soSemBaixa`, uma ocorrência que ganhou
 * baixa no meio do caminho fica de fora. Com `serie`, a série é travada antes, as ocorrências
 * dela (de `aPartirDe` em diante) são lidas já com a trava e `planejar` (o service) escolhe os
 * alvos; o modelo da série (as próximas que o job criar) e a âncora do vencimento mudam junto.
 *
 * @param {string} tenantId
 * @param {{
 *   campos: Record<string, unknown>, soSemBaixa: boolean, alvos?: Alvos,
 *   serie?: { id: string, aPartirDe: number, ancora?: { dia: string, ordem: number } },
 *   planejar?: (ocorrencias: Ocorrencia[]) => Alvos,
 * }} edicao
 * @returns {Promise<string[]>} os ids que mudaram
 */
export function editarLancamentos(tenantId, { campos, soSemBaixa, alvos, serie, planejar }) {
  return getTenantClient(tenantId, async (tx) => {
    if (serie) {
      await travarSeries(tx, tenantId, Prisma.sql`id = ${serie.id}::uuid`);
    }

    const { ids, vencimentos } = serie
      ? /** @type {NonNullable<typeof planejar>} */ (planejar)(
          await ocorrenciasDaSerie(tx, tenantId, serie),
        )
      : /** @type {Alvos} */ (alvos);
    const sets = atribuicoes(campos, Prisma.raw('l'));
    const vencimentoPorId = vencimentos ?? new Map();
    const idsComVencimento = [...vencimentoPorId.keys()];

    sets.push(Prisma.sql`
      vencimento = COALESCE(
        (
          SELECT t.vencimento
          FROM unnest(${idsComVencimento}::uuid[], ${[...vencimentoPorId.values()]}::date[])
            AS t (id, vencimento)
          WHERE t.id = l.id
        ),
        l.vencimento
      )
    `);

    sets.push(Prisma.sql`updated_at = now()`);

    await travarLancamentos(tx, tenantId, ids);

    const alteradas = await tx.$queryRaw`
      UPDATE modulo_financeiro.fin_lancamento l
      SET
        ${Prisma.join(sets, ', ')}
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND l.id = ANY (${ids}::UUID[])
        AND l.excluido_em IS NULL
        AND (
          NOT ${soSemBaixa}::boolean
          OR NOT EXISTS (
            SELECT
              1
            FROM
              modulo_financeiro.fin_baixa b
            WHERE
              b.tenant_id = l.tenant_id
              AND b.lancamento_id = l.id
              AND b.estornada_em IS NULL
          )
        )
      RETURNING
        l.id
    `;

    // Nada mudou (ganhou baixa ou foi para a lixeira no meio do caminho): a série fica como está.
    if (serie && alteradas.length > 0) {
      const setsDaSerie = atribuicoes(campos, Prisma.raw('fin_serie'));

      if (serie.ancora) {
        setsDaSerie.push(
          Prisma.sql`ancora = ${serie.ancora.dia}::date, ancora_ordem = ${serie.ancora.ordem}::int`,
        );
      }

      setsDaSerie.push(Prisma.sql`updated_at = now()`);

      await tx.$executeRaw`
        UPDATE modulo_financeiro.fin_serie
        SET
          ${Prisma.join(setsDaSerie, ', ')}
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${serie.id}::uuid
      `;
    }

    return alteradas.map((linha) => linha.id);
  });
}

/**
 * Manda para a lixeira as ocorrências sem baixa ativa: o lançamento `id`, ou, com `serie`, as
 * ocorrências dela de `aPartirDe` em diante (lidas com a série travada). Com `encerrar`, a série
 * para de gerar antes de `aPartirDe` (excluir "esta e as próximas" da recorrência).
 *
 * @param {string} tenantId
 * @param {{
 *   id: string, usuarioId: string,
 *   serie?: { id: string, aPartirDe: number, encerrar: boolean },
 * }} pedido
 * @returns {Promise<number>}
 */
export function excluirLancamentos(tenantId, { id, usuarioId, serie }) {
  return getTenantClient(tenantId, async (tx) => {
    let ids = [id];

    if (serie) {
      await travarSeries(tx, tenantId, Prisma.sql`id = ${serie.id}::uuid`);
      ids = (await ocorrenciasDaSerie(tx, tenantId, serie)).map((ocorrencia) => ocorrencia.id);
    }

    await travarLancamentos(tx, tenantId, ids);

    const excluidos = await tx.$executeRaw`
      UPDATE modulo_financeiro.fin_lancamento l
      SET
        excluido_em = now(),
        excluido_por = ${usuarioId}::uuid,
        updated_at = now()
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND l.id = ANY (${ids}::UUID[])
        AND l.excluido_em IS NULL
        AND NOT EXISTS (
          SELECT
            1
          FROM
            modulo_financeiro.fin_baixa b
          WHERE
            b.tenant_id = l.tenant_id
            AND b.lancamento_id = l.id
            AND b.estornada_em IS NULL
        )
    `;

    if (serie?.encerrar && excluidos > 0) {
      const aposOrdem = serie.aPartirDe - 1;

      await tx.$executeRaw`
        UPDATE modulo_financeiro.fin_serie
        SET
          encerrada_apos_ordem = LEAST(COALESCE(encerrada_apos_ordem, ${aposOrdem}::int), ${aposOrdem}::int),
          updated_at = now()
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${serie.id}::uuid
      `;
    }

    return excluidos;
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export function restaurarLancamento(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    // Trava antes de olhar a comissão: o estorno que a cancela trava a mesma linha.
    await tx.$queryRaw`
      SELECT
        1
      FROM
        modulo_financeiro.fin_lancamento
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
      FOR UPDATE
    `;

    if (await comissaoCancelada(tx, tenantId, id)) {
      return 'comissao_cancelada';
    }

    const restaurados = await tx.$executeRaw`
      UPDATE modulo_financeiro.fin_lancamento
      SET
        excluido_em = NULL,
        excluido_por = NULL,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND excluido_em IS NOT NULL
    `;

    return restaurados > 0;
  });
}

/**
 * As recorrências, com a última ordem já criada (mesmo a que foi para a lixeira e foi purgada:
 * `ultima_ordem` da série guarda o máximo, para a ocorrência excluída nunca voltar) e quantas
 * ocorrências fora da lixeira vencem de `hoje` em diante.
 *
 * @param {string} tenantId
 * @param {string} hoje
 */
export function listarRecorrenciasAtivas(tenantId, hoje) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        s.id,
        s.frequencia,
        to_char(s.ancora, 'YYYY-MM-DD') AS ancora,
        s.ancora_ordem,
        to_char(s.termino, 'YYYY-MM-DD') AS termino,
        s.encerrada_apos_ordem,
        GREATEST(s.ultima_ordem, COALESCE(max(l.ordem), 0)) AS ultima_ordem,
        count(*) FILTER (
          WHERE
            l.excluido_em IS NULL
            AND l.vencimento >= ${hoje}::date
        ) AS futuras
      FROM
        modulo_financeiro.fin_serie s
        LEFT JOIN modulo_financeiro.fin_lancamento l ON l.tenant_id = s.tenant_id
        AND l.serie_id = s.id
      WHERE
        s.tenant_id = ${tenantId}::uuid
        AND s.tipo = 'recorrencia'
      GROUP BY
        s.id
    `;

    return linhas.map((linha) => ({
      id: linha.id,
      frequencia: linha.frequencia,
      ancora: linha.ancora,
      ancoraOrdem: linha.ancora_ordem,
      termino: linha.termino,
      encerradaAposOrdem: linha.encerrada_apos_ordem,
      ultimaOrdem: numero(linha.ultima_ordem),
      futuras: numero(linha.futuras),
    }));
  });
}

/**
 * Cria as ocorrências da série a partir do modelo dela. Idempotente: a ordem já criada fica. Os
 * vencimentos foram calculados com a âncora `base`, lida antes: com a série travada, nada é
 * criado se a âncora mudou nesse meio tempo, nem depois do encerramento (a próxima rodada
 * recalcula).
 *
 * @param {string} tenantId
 * @param {string} serieId
 * @param {{ ancora: string, ancoraOrdem: number }} base
 * @param {{ ordem: number, vencimento: string }[]} ocorrencias
 * @returns {Promise<number>}
 */
export function gerarOcorrencias(tenantId, serieId, base, ocorrencias) {
  return getTenantClient(tenantId, async (tx) => {
    await travarSeries(tx, tenantId, Prisma.sql`id = ${serieId}::uuid`);

    const geradas = await tx.$queryRaw`
      INSERT INTO
        modulo_financeiro.fin_lancamento (
          tenant_id,
          natureza,
          descricao,
          valor_centavos,
          vencimento,
          categoria_id,
          categoria_detalhe,
          pessoa_id,
          contraparte,
          observacao,
          comissao,
          serie_id,
          ordem,
          criado_por
        )
      SELECT
        s.tenant_id,
        s.natureza,
        s.descricao,
        s.valor_centavos,
        t.vencimento,
        s.categoria_id,
        s.categoria_detalhe,
        s.pessoa_id,
        s.contraparte,
        s.observacao,
        s.comissao,
        s.id,
        t.ordem,
        s.criado_por
      FROM
        modulo_financeiro.fin_serie s
        CROSS JOIN unnest(${ocorrencias.map((item) => item.ordem)}::INT[], ${ocorrencias.map((item) => item.vencimento)}::date[]) AS t (ordem, vencimento)
      WHERE
        s.tenant_id = ${tenantId}::uuid
        AND s.id = ${serieId}::uuid
        AND s.ancora = ${base.ancora}::date
        AND s.ancora_ordem = ${base.ancoraOrdem}::int
        AND (
          s.encerrada_apos_ordem IS NULL
          OR t.ordem <= s.encerrada_apos_ordem
        )
      ON CONFLICT (tenant_id, serie_id, ordem) DO NOTHING
      RETURNING
        ordem
    `;

    await marcarUltimaOrdem(tx, tenantId, serieId, geradas);

    return geradas.length;
  });
}

/**
 * Guarda na série a maior ordem já criada.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} serieId
 * @param {{ ordem: number | null }[]} ocorrencias
 */
function marcarUltimaOrdem(tx, tenantId, serieId, ocorrencias) {
  const maior = Math.max(0, ...ocorrencias.map((item) => item.ordem ?? 0));

  return tx.$executeRaw`
    UPDATE modulo_financeiro.fin_serie
    SET
      ultima_ordem = GREATEST(ultima_ordem, ${maior}::int)
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${serieId}::uuid
  `;
}

/**
 * Apaga de vez o que está na lixeira desde antes de `limite` (baixas estornadas saem em
 * cascata) e devolve os comprovantes delas, para o armazenamento apagar. Lançamento com baixa
 * ativa nunca é apagado, nem que tenha ido para a lixeira por alguma corrida.
 *
 * @param {string} tenantId
 * @param {Date} limite
 * @returns {Promise<{ apagados: number, arquivos: string[] }>}
 */
export function purgarLixeira(tenantId, limite) {
  return getTenantClient(tenantId, async (tx) => {
    const vencidos = await tx.$queryRaw`
      SELECT
        l.id
      FROM
        modulo_financeiro.fin_lancamento l
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND l.excluido_em < ${limite}
        -- O que veio de fora (pagamento de cliente) fica na lixeira: apagar de vez o faria voltar.
        AND l.origem_externa IS NULL
        AND NOT EXISTS (
          SELECT
            1
          FROM
            modulo_financeiro.fin_baixa b
          WHERE
            b.tenant_id = l.tenant_id
            AND b.lancamento_id = l.id
            AND b.estornada_em IS NULL
        )
      ORDER BY
        l.id
      FOR UPDATE
    `;
    const ids = vencidos.map((linha) => linha.id);

    if (ids.length === 0) {
      return { apagados: 0, arquivos: [] };
    }

    const arquivos = await tx.$queryRaw`
      SELECT
        comprovante_arquivo_id AS id
      FROM
        modulo_financeiro.fin_baixa
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lancamento_id = ANY (${ids}::UUID[])
        AND comprovante_arquivo_id IS NOT NULL
    `;

    const apagados = await tx.$executeRaw`
      DELETE FROM modulo_financeiro.fin_lancamento
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ANY (${ids}::UUID[])
    `;

    return { apagados, arquivos: arquivos.map((linha) => linha.id) };
  });
}

/**
 * As pessoas do CRM ligadas a lançamentos ou séries do tenant.
 *
 * @param {string} tenantId
 * @returns {Promise<string[]>}
 */
export function listarPessoasVinculadas(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        pessoa_id
      FROM
        modulo_financeiro.fin_lancamento
      WHERE
        tenant_id = ${tenantId}::uuid
        AND pessoa_id IS NOT NULL
      UNION
      SELECT
        pessoa_id
      FROM
        modulo_financeiro.fin_serie
      WHERE
        tenant_id = ${tenantId}::uuid
        AND pessoa_id IS NOT NULL
    `;

    return linhas.map((linha) => linha.pessoa_id);
  });
}

/**
 * Troca cada pessoa pelo id atual (mesclagem) ou tira o vínculo (`null`).
 *
 * @param {string} tenantId
 * @param {{ de: string, para: string | null }[]} trocas
 * @returns {Promise<number>}
 */
export function trocarPessoas(tenantId, trocas) {
  const de = trocas.map((troca) => troca.de);
  const para = trocas.map((troca) => troca.para);

  return getTenantClient(tenantId, async (tx) => {
    await travarSeries(tx, tenantId, Prisma.sql`pessoa_id = ANY (${de}::UUID[])`);
    await travarLancamentosOnde(tx, tenantId, Prisma.sql`pessoa_id = ANY (${de}::UUID[])`);

    const lancamentos = await tx.$executeRaw`
      UPDATE modulo_financeiro.fin_lancamento l
      SET
        pessoa_id = t.para,
        updated_at = now()
      FROM
        unnest(${de}::UUID[], ${para}::UUID[]) AS t (de, para)
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND l.pessoa_id = t.de
    `;

    await tx.$executeRaw`
      UPDATE modulo_financeiro.fin_serie s
      SET
        pessoa_id = t.para,
        updated_at = now()
      FROM
        unnest(${de}::UUID[], ${para}::UUID[]) AS t (de, para)
      WHERE
        s.tenant_id = ${tenantId}::uuid
        AND s.pessoa_id = t.de
    `;

    return lancamentos;
  });
}
