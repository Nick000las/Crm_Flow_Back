/**
 * @file Fragmentos SQL dos filtros de oportunidade (lista e quadro comercial). Todos esperam `l` =
 * a leitura da oportunidade com a pessoa; quem junta é o repository.
 */
import { Prisma } from '@prisma/client';

export const oportunidadeNaLixeiraSql = () => Prisma.sql`l.deal_excluida_em IS NOT NULL`;

export const oportunidadeArquivadaSql = () =>
  Prisma.sql`l.deal_excluida_em IS NULL AND l.deal_arquivada_em IS NOT NULL`;

export const oportunidadeAtivaSql = () =>
  Prisma.sql`l.deal_excluida_em IS NULL AND l.deal_arquivada_em IS NULL`;

/** @param {number} minimo @param {number} maximo  inclusivos */
export const faixaDaPontuacaoSql = (minimo, maximo) => Prisma.sql`EXISTS (
      SELECT 1 FROM modulo_crm.lead_pontuacao_conversa pc
      WHERE pc.tenant_id = l.tenant_id AND pc.lead_id = l.id
        AND pc.score BETWEEN ${minimo} AND ${maximo}
    )`;

/** @param {string[]} categorias  categoria da etapa em que o card está (S2-014) */
export const categoriaDaEtapaSql = (categorias) =>
  Prisma.sql`l.status_category = ANY(${categorias}::text[])`;

/**
 * A busca da pessoa OU o título da oportunidade, este sempre dentro do resto do filtro.
 *
 * @param {Prisma.Sql[]} comBusca
 * @param {Prisma.Sql[]} semBusca
 * @param {string} padrao  já escapado para `ILIKE`
 */
export const buscaOuTituloSql = (comBusca, semBusca, padrao) =>
  Prisma.sql`((${Prisma.join(comBusca, ' AND ')}) OR (${Prisma.join(semBusca, ' AND ')} AND l.deal_titulo ILIKE ${padrao}))`;

/** @param {string} tenantId */
export const doTenantSql = (tenantId) => Prisma.sql`l.tenant_id = ${tenantId}::uuid`;

/** @param {string[]} pipelineIds */
export const foraDosPipelinesSql = (pipelineIds) =>
  Prisma.sql`l.pipeline_id <> ALL(${pipelineIds}::uuid[])`;

/** @param {string} pipelineId */
export const noPipelineSql = (pipelineId) => Prisma.sql`l.pipeline_id = ${pipelineId}::uuid`;

/** @param {string} etapa */
export const naEtapaSql = (etapa) => Prisma.sql`l.status = ${etapa}`;

/** @param {string} categoria */
export const naCategoriaSql = (categoria) => Prisma.sql`l.status_category = ${categoria}`;
