/**
 * @file ADAPTER: os campos de data da pessoa para as automações (S3-D02) e o filtro de quem está
 * num funil (S3-D02 e S3-D03). A data é de calendário: `AAAA-MM-DD`, sem fuso. Só lê.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/** As colunas de data que o dono pode usar (nunca texto do cliente no SQL). */
export const COLUNAS_DE_DATA = Object.freeze({
  proximo_followup: Prisma.sql`to_char(l.proximo_followup, 'YYYY-MM-DD')`,
  data_conversao: Prisma.sql`to_char(l.data_conversao, 'YYYY-MM-DD')`,
});

/** A expressão da data do campo: coluna do sistema ou valor do campo personalizado. */
const dataDoCampo = (campo) =>
  Object.hasOwn(COLUNAS_DE_DATA, campo)
    ? COLUNAS_DE_DATA[campo]
    : Prisma.sql`left(l.custom_fields ->> ${campo}, 10)`;

/** Pessoa com negócio no funil: na etapa pedida ou, sem etapa, aberto ou ganho. */
const noFunil = (pipelineId, etapa) => Prisma.sql`
  EXISTS (
    SELECT
      1
    FROM
      modulo_crm.crm_deal d
    WHERE
      d.tenant_id = l.tenant_id
      AND d.lead_id = l.id
      AND d.pipeline_id = ${pipelineId}::uuid
      AND d.deleted_at IS NULL
      AND (
        CASE
          WHEN ${etapa}::text IS NULL THEN d.status_category IN ('aberto', 'ganho')
          ELSE d.status = ${etapa}::text
        END
      )
  )
`;

const PESSOA_ATIVA = Prisma.sql`l.deleted_at IS NULL AND l.archived_at IS NULL AND l.anonimizado_em IS NULL`;

/** Os campos de data personalizados ativos. @param {string} tenantId */
export function listarCamposPersonalizadosDeData(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::TEXT AS chave,
        label AS nome
      FROM
        modulo_crm.crm_field
      WHERE
        tenant_id = ${tenantId}::uuid
        AND system_key IS NULL
        AND type = 'data'
        AND is_active
      ORDER BY
        position,
        label
    `,
  );
}

/** As pessoas do funil cuja data do campo é `data`, em ordem de id (paginado). */
export async function listarPessoasNaData(tenantId, consulta) {
  const { campo, data, pipelineId, etapa, aposPessoaId, limite } = consulta;
  const linhas = /** @type {{ id: string }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          l.id::TEXT
        FROM
          modulo_crm.leads l
        WHERE
          l.tenant_id = ${tenantId}::uuid
          AND ${PESSOA_ATIVA}
          AND ${dataDoCampo(campo)} = ${data}
          AND (
            ${aposPessoaId}::uuid IS NULL
            OR l.id > ${aposPessoaId}::uuid
          )
          AND ${noFunil(pipelineId, etapa)}
        ORDER BY
          l.id
        LIMIT
          ${limite}::INT
      `,
    )
  );

  return linhas.map((linha) => linha.id);
}

/** A data atual do campo da pessoa, ou `null`. */
export async function lerDataDaPessoa(tenantId, pessoaId, campo) {
  const linhas = /** @type {{ data: string | null }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          ${dataDoCampo(campo)} AS data
        FROM
          modulo_crm.leads l
        WHERE
          l.tenant_id = ${tenantId}::uuid
          AND l.id = ${pessoaId}::uuid
          AND l.deleted_at IS NULL
      `,
    )
  );

  return linhas[0]?.data ?? null;
}

/** Das pessoas pedidas, as do funil sem atividade no CRM depois de `ate`. */
export async function filtrarPessoasParadas(tenantId, { pipelineId, etapa, pessoaIds, ate }) {
  const linhas = /** @type {{ id: string }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          l.id::TEXT
        FROM
          modulo_crm.leads l
        WHERE
          l.tenant_id = ${tenantId}::uuid
          AND l.id = ANY (${pessoaIds}::UUID[])
          AND ${PESSOA_ATIVA}
          AND (
            l.ultima_interacao_em IS NULL
            OR l.ultima_interacao_em AT TIME ZONE 'UTC' <= ${ate}::timestamptz
          )
          AND ${noFunil(pipelineId, etapa)}
      `,
    )
  );

  return linhas.map((linha) => linha.id);
}
