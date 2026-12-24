/**
 * @file ADAPTER: orçamentos do negócio (`modulo_crm.crm_orcamento`, `crm_orcamento_item` e
 * `crm_orcamento_historico`, migration 0145). Toda leitura e escrita por `getTenantClient` (RLS)
 * e com `tenant_id` no WHERE. A gravação roda sob a trava do negócio (`comNegocioTravado`), que
 * também serializa a numeração das versões. Não decide regra: só lê, grava e mapeia colunas.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {{
 *   id: string, posicao: number, catalogo_item_id: string | null, nome: string,
 *   quantidade: number, preco_unitario_centavos: number, desconto_centesimos: number,
 *   bruto_centavos: number, desconto_centavos: number, total_centavos: number,
 * }} LinhaDoItem
 * @typedef {{
 *   id: string, deal_id: string, numero: number, situacao: string, validade: Date,
 *   observacoes: string | null, moeda: string, desconto_geral_centesimos: number,
 *   subtotal_centavos: number, desconto_itens_centavos: number,
 *   desconto_geral_centavos: number, total_centavos: number,
 *   excecao_teto_por: string | null, excecao_teto_por_nome: string | null,
 *   excecao_teto_em: Date | null, versao: number, criado_por: string | null,
 *   criado_por_nome: string | null, enviado_em: Date | null, decidido_em: Date | null,
 *   created_at: Date, updated_at: Date, itens: LinhaDoItem[],
 * }} LinhaDoOrcamento
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Tx
 */

/** BIGINT chega como `BigInt` do driver: os valores cabem com folga no inteiro seguro. */
const COLUNAS_BIGINT_DO_ORCAMENTO = Object.freeze([
  'subtotal_centavos',
  'desconto_itens_centavos',
  'desconto_geral_centavos',
  'total_centavos',
]);
const COLUNAS_BIGINT_DO_ITEM = Object.freeze([
  'preco_unitario_centavos',
  'bruto_centavos',
  'desconto_centavos',
  'total_centavos',
]);

/**
 * @param {Record<string, any>} linha
 * @param {readonly string[]} colunas
 */
function comNumeros(linha, colunas) {
  const convertida = { ...linha };

  for (const coluna of colunas) {
    convertida[coluna] = Number(linha[coluna]);
  }

  return convertida;
}

/**
 * Orçamentos (com os itens) de um conjunto de ids, na ordem pedida pelo SQL de quem chama.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {Record<string, any>[]} linhas
 * @returns {Promise<LinhaDoOrcamento[]>}
 */
async function comItens(tx, tenantId, linhas) {
  if (linhas.length === 0) {
    return [];
  }

  const ids = linhas.map((linha) => linha.id);
  const itens = await tx.$queryRaw`
    SELECT
      id::text,
      orcamento_id::text,
      posicao,
      catalogo_item_id::text,
      nome,
      quantidade,
      preco_unitario_centavos,
      desconto_centesimos,
      bruto_centavos,
      desconto_centavos,
      total_centavos
    FROM
      modulo_crm.crm_orcamento_item
    WHERE
      tenant_id = ${tenantId}::uuid
      AND orcamento_id = ANY (${ids}::UUID[])
    ORDER BY
      orcamento_id,
      posicao
  `;

  return linhas.map((linha) => ({
    ...comNumeros(linha, COLUNAS_BIGINT_DO_ORCAMENTO),
    itens: itens
      .filter((item) => item.orcamento_id === linha.id)
      .map((item) => comNumeros(item, COLUNAS_BIGINT_DO_ITEM)),
  }));
}

/**
 * Orçamentos do negócio, com os nomes de quem criou e de quem autorizou a exceção do teto.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ dealId?: string, orcamentoId?: string, travar?: boolean }} filtro
 */
async function selecionarOrcamentos(tx, tenantId, { dealId, orcamentoId }) {
  const linhas = await tx.$queryRaw`
    SELECT
      o.id::text,
      o.deal_id::text,
      o.numero,
      o.situacao,
      o.validade,
      o.observacoes,
      o.moeda,
      o.desconto_geral_centesimos,
      o.subtotal_centavos,
      o.desconto_itens_centavos,
      o.desconto_geral_centavos,
      o.total_centavos,
      o.excecao_teto_por::text,
      e.nome AS excecao_teto_por_nome,
      o.excecao_teto_em,
      o.versao,
      o.criado_por::text,
      c.nome AS criado_por_nome,
      o.enviado_em,
      o.decidido_em,
      o.created_at,
      o.updated_at
    FROM
      modulo_crm.crm_orcamento o
      LEFT JOIN public.usuarios c ON c.tenant_id = o.tenant_id
      AND c.id = o.criado_por
      LEFT JOIN public.usuarios e ON e.tenant_id = o.tenant_id
      AND e.id = o.excecao_teto_por
    WHERE
      o.tenant_id = ${tenantId}::uuid
      AND (
        ${dealId ?? null}::uuid IS NULL
        OR o.deal_id = ${dealId ?? null}::uuid
      )
      AND (
        ${orcamentoId ?? null}::uuid IS NULL
        OR o.id = ${orcamentoId ?? null}::uuid
      )
    ORDER BY
      o.numero DESC
  `;

  return comItens(tx, tenantId, linhas);
}

/**
 * Orçamentos do negócio, do mais novo (maior número) para o mais antigo.
 *
 * @param {string} tenantId
 * @param {string} dealId
 * @returns {Promise<LinhaDoOrcamento[]>}
 */
export function listarOrcamentosDoNegocio(tenantId, dealId) {
  return getTenantClient(tenantId, (tx) => selecionarOrcamentos(tx, tenantId, { dealId }));
}

/**
 * O orçamento mais novo (maior número) de cada negócio da lista, sem itens (S2-E03, painel da
 * conversa). Negócio sem orçamento não tem linha.
 *
 * @param {string} tenantId
 * @param {string[]} dealIds
 * @returns {Promise<{ id: string, deal_id: string, numero: number, situacao: string,
 *   validade: Date, moeda: string, total_centavos: number }[]>}
 */
export async function listarUltimosOrcamentosDosNegocios(tenantId, dealIds) {
  if (dealIds.length === 0) {
    return [];
  }

  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT DISTINCT
        ON (o.deal_id) o.id::text,
        o.deal_id::text,
        o.numero,
        o.situacao,
        o.validade,
        o.moeda,
        o.total_centavos
      FROM
        modulo_crm.crm_orcamento o
      WHERE
        o.tenant_id = ${tenantId}::uuid
        AND o.deal_id = ANY (${dealIds}::UUID[])
      ORDER BY
        o.deal_id,
        o.numero DESC
    `,
  );

  return linhas.map((linha) => ({ ...linha, total_centavos: Number(linha.total_centavos) }));
}

/**
 * Um orçamento pelo id (do negócio, se `dealId` vier). `undefined` se não existe neste tenant.
 *
 * @param {string} tenantId
 * @param {{ orcamentoId: string, dealId?: string }} alvo
 * @returns {Promise<LinhaDoOrcamento | undefined>}
 */
export function buscarOrcamento(tenantId, { orcamentoId, dealId }) {
  return getTenantClient(
    tenantId,
    async (tx) => (await selecionarOrcamentos(tx, tenantId, { dealId, orcamentoId }))[0],
  );
}

/**
 * Mesma leitura, dentro da transação de quem grava (depois da trava).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ orcamentoId: string, dealId: string }} alvo
 * @returns {Promise<LinhaDoOrcamento | undefined>}
 */
export async function buscarOrcamentoNaTransacao(tx, tenantId, alvo) {
  return (await selecionarOrcamentos(tx, tenantId, alvo))[0];
}

/**
 * Abre a transação, trava o negócio (`FOR UPDATE`) e entrega ao caso de uso o negócio e a
 * situação da pessoa. Negócio inexistente no tenant: `undefined`, sem chamar o caso de uso.
 * A trava serializa a numeração e as edições concorrentes do mesmo negócio.
 *
 * @template T
 * @param {string} tenantId
 * @param {string} dealId
 * @param {(tx: Tx, negocio: { id: string, archived_at: Date | null, deleted_at: Date | null,
 *   anonimizado_em: Date | null }) => Promise<T>} casoDeUso
 * @returns {Promise<T | undefined>}
 */
export function comNegocioTravado(tenantId, dealId, casoDeUso) {
  return getTenantClient(tenantId, async (tx) => {
    const [negocio] = await tx.$queryRaw`
      SELECT
        d.id::text,
        d.archived_at,
        d.deleted_at,
        l.anonimizado_em
      FROM
        modulo_crm.crm_deal d
        JOIN modulo_crm.leads l ON l.tenant_id = d.tenant_id
        AND l.id = d.lead_id
      WHERE
        d.tenant_id = ${tenantId}::uuid
        AND d.id = ${dealId}::uuid
      FOR UPDATE OF
        d
    `;

    if (!negocio) {
      return undefined;
    }

    return casoDeUso(tx, negocio);
  });
}

/**
 * Próximo número de versão do negócio (chamar com o negócio travado).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} dealId
 * @returns {Promise<number>}
 */
export async function proximoNumero(tx, tenantId, dealId) {
  const [{ proximo }] = await tx.$queryRaw`
    SELECT
      COALESCE(max(numero), 0) + 1 AS proximo
    FROM
      modulo_crm.crm_orcamento
    WHERE
      tenant_id = ${tenantId}::uuid
      AND deal_id = ${dealId}::uuid
  `;

  return Number(proximo);
}

/**
 * @typedef {{
 *   validade: string, observacoes: string | null, descontoGeralCentesimos: number,
 *   subtotalCentavos: number, descontoItensCentavos: number, descontoGeralCentavos: number,
 *   totalCentavos: number, excecaoTetoPor: string | null, usuarioId: string | null,
 * }} DadosDoOrcamento
 * @typedef {{
 *   catalogoItemId: string | null, nome: string, quantidade: number,
 *   precoUnitarioCentavos: number, descontoCentesimos: number, brutoCentavos: number,
 *   descontoCentavos: number, totalCentavos: number,
 * }} DadosDoItem
 */

/**
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ dealId: string, numero: number, dados: DadosDoOrcamento }} novo
 * @returns {Promise<string>} id
 */
export async function inserirOrcamento(tx, tenantId, { dealId, numero, dados }) {
  const [{ id }] = await tx.$queryRaw`
    INSERT INTO
      modulo_crm.crm_orcamento (
        tenant_id,
        deal_id,
        numero,
        validade,
        observacoes,
        desconto_geral_centesimos,
        subtotal_centavos,
        desconto_itens_centavos,
        desconto_geral_centavos,
        total_centavos,
        excecao_teto_por,
        excecao_teto_em,
        criado_por,
        atualizado_por
      )
    VALUES
      (
        ${tenantId}::uuid,
        ${dealId}::uuid,
        ${numero},
        ${dados.validade}::date,
        ${dados.observacoes},
        ${dados.descontoGeralCentesimos},
        ${dados.subtotalCentavos}::bigint,
        ${dados.descontoItensCentavos}::bigint,
        ${dados.descontoGeralCentavos}::bigint,
        ${dados.totalCentavos}::bigint,
        ${dados.excecaoTetoPor}::uuid,
        CASE
          WHEN ${dados.excecaoTetoPor}::uuid IS NULL THEN NULL
          ELSE now()
        END,
        ${dados.usuarioId}::uuid,
        ${dados.usuarioId}::uuid
      )
    RETURNING
      id::text
  `;

  return id;
}

/**
 * Troca o conteúdo do rascunho e sobe a versão. A exceção do teto é mantida, trocada ou apagada
 * conforme `excecaoTetoPor` (`null` = o desconto voltou para dentro do teto).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} orcamentoId
 * @param {DadosDoOrcamento} dados
 */
export function atualizarOrcamento(tx, tenantId, orcamentoId, dados) {
  return tx.$executeRaw`
    UPDATE modulo_crm.crm_orcamento
    SET
      validade = ${dados.validade}::date,
      observacoes = ${dados.observacoes},
      desconto_geral_centesimos = ${dados.descontoGeralCentesimos},
      subtotal_centavos = ${dados.subtotalCentavos}::bigint,
      desconto_itens_centavos = ${dados.descontoItensCentavos}::bigint,
      desconto_geral_centavos = ${dados.descontoGeralCentavos}::bigint,
      total_centavos = ${dados.totalCentavos}::bigint,
      excecao_teto_por = ${dados.excecaoTetoPor}::uuid,
      excecao_teto_em = CASE
        WHEN ${dados.excecaoTetoPor}::uuid IS NULL THEN NULL
        WHEN excecao_teto_por = ${dados.excecaoTetoPor}::uuid THEN excecao_teto_em
        ELSE now()
      END,
      atualizado_por = ${dados.usuarioId}::uuid,
      versao = versao + 1
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${orcamentoId}::uuid
  `;
}

/**
 * Apaga os itens do orçamento e grava os novos, na ordem dada.
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} orcamentoId
 * @param {DadosDoItem[]} itens
 */
export async function gravarItens(tx, tenantId, orcamentoId, itens) {
  await tx.$executeRaw`
    DELETE FROM modulo_crm.crm_orcamento_item
    WHERE
      tenant_id = ${tenantId}::uuid
      AND orcamento_id = ${orcamentoId}::uuid
  `;

  if (itens.length === 0) {
    return;
  }

  const linhas = itens.map((item, posicao) => ({
    posicao,
    catalogo_item_id: item.catalogoItemId,
    nome: item.nome,
    quantidade: item.quantidade,
    preco_unitario_centavos: item.precoUnitarioCentavos,
    desconto_centesimos: item.descontoCentesimos,
    bruto_centavos: item.brutoCentavos,
    desconto_centavos: item.descontoCentavos,
    total_centavos: item.totalCentavos,
  }));

  await tx.$executeRaw`
    INSERT INTO
      modulo_crm.crm_orcamento_item (
        tenant_id,
        orcamento_id,
        posicao,
        catalogo_item_id,
        nome,
        quantidade,
        preco_unitario_centavos,
        desconto_centesimos,
        bruto_centavos,
        desconto_centavos,
        total_centavos
      )
    SELECT
      ${tenantId}::uuid,
      ${orcamentoId}::uuid,
      i.posicao,
      i.catalogo_item_id,
      i.nome,
      i.quantidade,
      i.preco_unitario_centavos,
      i.desconto_centesimos,
      i.bruto_centavos,
      i.desconto_centavos,
      i.total_centavos
    FROM
      jsonb_to_recordset(${JSON.stringify(linhas)}::jsonb) AS i (
        posicao smallint,
        catalogo_item_id uuid,
        nome text,
        quantidade int,
        preco_unitario_centavos bigint,
        desconto_centesimos int,
        bruto_centavos bigint,
        desconto_centavos bigint,
        total_centavos bigint
      )
  `;
}

/**
 * Muda a situação gravada, marca a data (enviado ou decidido) e sobe a versão. A exceção do teto
 * pode ser registrada na mesma escrita (o dono confirmou ao enviar).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} orcamentoId
 * @param {{ situacao: string, marcarEnvio: boolean, usuarioId: string | null,
 *   excecaoTetoPor: string | null }} mudanca
 */
export function gravarSituacao(tx, tenantId, orcamentoId, mudanca) {
  return tx.$executeRaw`
    UPDATE modulo_crm.crm_orcamento
    SET
      situacao = ${mudanca.situacao},
      enviado_em = CASE
        WHEN ${mudanca.marcarEnvio} THEN now()
        ELSE enviado_em
      END,
      decidido_em = CASE
        WHEN ${mudanca.marcarEnvio} THEN decidido_em
        ELSE now()
      END,
      excecao_teto_por = COALESCE(${mudanca.excecaoTetoPor}::uuid, excecao_teto_por),
      excecao_teto_em = CASE
        WHEN ${mudanca.excecaoTetoPor}::uuid IS NULL THEN excecao_teto_em
        ELSE now()
      END,
      atualizado_por = ${mudanca.usuarioId}::uuid,
      versao = versao + 1
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${orcamentoId}::uuid
  `;
}

/**
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string} orcamentoId
 */
export function apagarOrcamento(tx, tenantId, orcamentoId) {
  return tx.$executeRaw`
    DELETE FROM modulo_crm.crm_orcamento
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${orcamentoId}::uuid
  `;
}

/**
 * Uma linha no histórico append-only (quem, quando, antes/depois).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {{ dealId: string, orcamentoId: string | null, numero: number, acao: string,
 *   usuarioId: string | null, antes: unknown, depois: unknown }} linha
 */
export function inserirHistorico(tx, tenantId, linha) {
  return tx.$executeRaw`
    INSERT INTO
      modulo_crm.crm_orcamento_historico (tenant_id, deal_id, orcamento_id, numero, acao, usuario_id, antes, depois)
    VALUES
      (
        ${tenantId}::uuid,
        ${linha.dealId}::uuid,
        ${linha.orcamentoId}::uuid,
        ${linha.numero},
        ${linha.acao},
        ${linha.usuarioId}::uuid,
        ${linha.antes === null ? null : JSON.stringify(linha.antes)}::jsonb,
        ${linha.depois === null ? null : JSON.stringify(linha.depois)}::jsonb
      )
  `;
}

/**
 * O histórico do orçamento, do mais novo para o mais antigo, com o nome de quem fez.
 *
 * @param {string} tenantId
 * @param {{ orcamentoId: string, limite: number }} consulta
 */
export function listarHistoricoDoOrcamento(tenantId, { orcamentoId, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        h.id::text,
        h.acao,
        h.numero,
        h.usuario_id::text,
        u.nome AS usuario_nome,
        h.antes,
        h.depois,
        h.created_at
      FROM
        modulo_crm.crm_orcamento_historico h
        LEFT JOIN public.usuarios u ON u.tenant_id = h.tenant_id
        AND u.id = h.usuario_id
      WHERE
        h.tenant_id = ${tenantId}::uuid
        AND h.orcamento_id = ${orcamentoId}::uuid
      ORDER BY
        h.created_at DESC,
        h.id DESC
      LIMIT
        ${limite}
    `,
  );
}

/**
 * Itens do catálogo do tenant pelos ids (ativos e inativos: quem chama decide). `preco_centavos`
 * é o preço VIGENTE (S2-AJ02): o preço especial dentro da vigência, senão o normal.
 *
 * @param {string} tenantId
 * @param {string[]} ids
 * @returns {Promise<{ id: string, nome: string, preco_centavos: number | null, ativo: boolean,
 *   a_partir_de: boolean }[]>}
 */
export function buscarItensDoCatalogoPorIds(tenantId, ids) {
  if (ids.length === 0) {
    return Promise.resolve([]);
  }

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        nome,
        CASE
          WHEN preco_especial_centavos IS NOT NULL
          AND (
            preco_especial_inicio IS NULL
            OR preco_especial_inicio <= CURRENT_TIMESTAMP
          )
          AND (
            preco_especial_fim IS NULL
            OR preco_especial_fim > CURRENT_TIMESTAMP
          ) THEN preco_especial_centavos
          ELSE preco_centavos
        END AS preco_centavos,
        ativo,
        a_partir_de
      FROM
        modulo_crm.catalogo_item
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ANY (${ids}::UUID[])
    `,
  );
}

/**
 * C4: some o texto livre dos orçamentos dos negócios das pessoas anonimizadas (chamado dentro da
 * transação da anonimização).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {string[]} leadIds
 */
export function apagarObservacoesDasPessoas(tx, tenantId, leadIds) {
  return tx.$executeRaw`
    UPDATE modulo_crm.crm_orcamento o
    SET
      observacoes = NULL
    FROM
      modulo_crm.crm_deal d
    WHERE
      o.tenant_id = ${tenantId}::uuid
      AND d.tenant_id = o.tenant_id
      AND d.id = o.deal_id
      AND d.lead_id = ANY (${leadIds}::UUID[])
      AND o.observacoes IS NOT NULL
  `;
}
