/**
 * @file ADAPTER: a lista de oportunidades (S2-012), lida da mesma leitura do quadro comercial.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { DIRECOES_DE_ORDEM } from '../constants.js';
import { FONTE_CARDS } from './crm-quadro.repository.js';

/**
 * ADAPTER: a lista de oportunidades (S2-012). Cada linha é uma oportunidade com a pessoa, o funil
 * e a etapa dela, sobre `FONTE_CARDS` (a leitura do quadro): o filtro de pessoas vale igual aqui.
 * Quem monta as condições é o service; o `ORDER BY` fecha com o id, e a página fica estável.
 *
 * @typedef {{ coluna: string, tipo: string, direcao: string }} Ordem  `coluna` vem de
 *   `ORDENS_DA_LISTA`, nunca do cliente
 */

/** @param {Prisma.Sql[]} condicoes */
const onde = (condicoes) => Prisma.join(condicoes, ' AND ');

/**
 * @param {string} tenantId
 * @param {{ condicoes: Prisma.Sql[], ordem: Ordem, limite: number, deslocamento: number }} consulta
 * @returns {Promise<Record<string, any>[]>}
 */
export function listarOportunidadesDaLista(tenantId, { condicoes, ordem, limite, deslocamento }) {
  const expressao = Prisma.raw(ordem.coluna);
  const direcao = Prisma.raw(ordem.direcao === DIRECOES_DE_ORDEM.ASC ? 'ASC' : 'DESC');

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        d.*,
        d.id::text,
        d.lead_id::text,
        d.pipeline_id::text,
        l.nome AS pessoa_nome,
        l.ultima_interacao_em,
        p.name AS pipeline_nome,
        o.label AS etapa_nome,
        o.default_probability::int AS probabilidade_padrao
      FROM
        ${FONTE_CARDS} l
        JOIN modulo_crm.crm_deal d ON d.tenant_id = l.tenant_id
        AND d.id = l.deal_id
        JOIN modulo_crm.crm_pipeline p ON p.tenant_id = d.tenant_id
        AND p.id = d.pipeline_id
        LEFT JOIN modulo_crm.crm_option o ON o.tenant_id = l.tenant_id
        AND o.id = l.funil_estagio_id
      WHERE
        ${onde(condicoes)}
      ORDER BY
        ${expressao} ${direcao} NULLS LAST,
        l.deal_id ${direcao}
      LIMIT
        ${limite}
      OFFSET
        ${deslocamento}
    `,
  );
}

/**
 * O total sai do banco, sobre o filtro inteiro, nunca da página.
 *
 * @param {string} tenantId
 * @param {Prisma.Sql[]} condicoes
 * @returns {Promise<number>}
 */
export function contarOportunidadesDaLista(tenantId, condicoes) {
  return getTenantClient(tenantId, async (tx) => {
    const [{ total }] = await tx.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        ${FONTE_CARDS} l
      WHERE
        ${onde(condicoes)}
    `;

    return total;
  });
}

/**
 * S2-013: uma oportunidade com a pessoa, o funil e a etapa dela, no formato das linhas da lista.
 * Fora da lixeira (da oportunidade e da pessoa); arquivada ainda vem (o painel mostra o aviso).
 *
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<Record<string, any> | undefined>}
 */
export function buscarOportunidadeDoPainel(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      SELECT
        d.*,
        d.id::text,
        d.lead_id::text,
        d.pipeline_id::text,
        l.nome AS pessoa_nome,
        l.ultima_interacao_em,
        p.name AS pipeline_nome,
        o.label AS etapa_nome,
        o.default_probability::int AS probabilidade_padrao
      FROM
        modulo_crm.crm_deal d
        JOIN modulo_crm.leads l ON l.tenant_id = d.tenant_id
        AND l.id = d.lead_id
        JOIN modulo_crm.crm_pipeline p ON p.tenant_id = d.tenant_id
        AND p.id = d.pipeline_id
        LEFT JOIN modulo_crm.crm_option o ON o.tenant_id = d.tenant_id
        AND o.pipeline_id = d.pipeline_id
        AND o.kind = 'status'
        AND o.key = d.status
      WHERE
        d.tenant_id = ${tenantId}::uuid
        AND d.id = ${id}::uuid
        AND d.deleted_at IS NULL
        AND l.deleted_at IS NULL
    `;

    return linha;
  });
}
