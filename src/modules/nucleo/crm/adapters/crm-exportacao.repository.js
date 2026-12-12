/**
 * @file ADAPTER da exportação (M5 da sprint de negócio): a permissão por usuário e as
 * leituras de oportunidades e tarefas para a planilha. Tudo sob RLS do tenant.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import { TIPOS_LISTA } from '../constants.js';
import { condicaoPessoaVisivel } from './crm-lead-read-model.js';

/**
 * @param {string} tenantId
 * @param {string} usuarioId
 */
export async function temPermissaoDeExportar(tenantId, usuarioId) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        1
      FROM
        modulo_crm.crm_exportacao_permissao
      WHERE
        tenant_id = ${tenantId}::uuid
        AND usuario_id = ${usuarioId}::uuid
    `,
  );

  return linhas.length > 0;
}

/**
 * Conceder (e listar) vale só para OPERADOR ativo; revogar vale para
 * qualquer usuário do tenant (desativado ou com o papel trocado), para não
 * deixar permissão órfã.
 *
 * @param {string} tenantId @param {{ soOperadorAtivo?: boolean }} [opcoes]
 */
const DO_OPERADOR = (tenantId, { soOperadorAtivo = true } = {}) => Prisma.sql`
  u.tenant_id = ${tenantId}::uuid
  ${soOperadorAtivo ? Prisma.sql`AND u.role = ${ROLES.OPERADOR} AND u.ativo` : Prisma.empty}
`;

/**
 * Os OPERADORES ativos do tenant, com a permissão de cada um.
 *
 * @param {string} tenantId
 */
export function listarOperadoresComPermissao(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        u.id::text AS usuario_id,
        u.nome,
        u.email,
        p.criado_em,
        p.concedido_por::text
      FROM
        usuarios u
        LEFT JOIN modulo_crm.crm_exportacao_permissao p ON p.tenant_id = u.tenant_id
        AND p.usuario_id = u.id
      WHERE
        ${DO_OPERADOR(tenantId)}
      ORDER BY
        u.nome
    `,
  );
}

/**
 * Concede (só a OPERADOR ativo) ou revoga (a qualquer OPERADOR do tenant,
 * para não sobrar permissão de quem foi desativado). Devolve a linha do
 * operador depois da mudança, ou `null` se ele não serve.
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string, podeExportar: boolean, donoId: string }} mudanca
 */
export function definirPermissaoDeExportar(tenantId, { usuarioId, podeExportar, donoId }) {
  return getTenantClient(tenantId, async (tx) => {
    const [operador] = await tx.$queryRaw`
      SELECT
        u.id
      FROM
        usuarios u
      WHERE
        ${DO_OPERADOR(tenantId, { soOperadorAtivo: podeExportar })}
        AND u.id = ${usuarioId}::uuid
      FOR UPDATE
    `;

    if (!operador) {
      return null;
    }

    if (podeExportar) {
      await tx.$executeRaw`
        INSERT INTO
          modulo_crm.crm_exportacao_permissao (tenant_id, usuario_id, concedido_por)
        VALUES
          (${tenantId}::uuid, ${usuarioId}::uuid, ${donoId}::uuid)
        ON CONFLICT (tenant_id, usuario_id) DO NOTHING
      `;
    } else {
      await tx.$executeRaw`
        DELETE FROM modulo_crm.crm_exportacao_permissao
        WHERE
          tenant_id = ${tenantId}::uuid
          AND usuario_id = ${usuarioId}::uuid
      `;
    }

    const [linha] = await tx.$queryRaw`
      SELECT
        u.id::text AS usuario_id,
        u.nome,
        u.email,
        p.criado_em,
        p.concedido_por::text
      FROM
        usuarios u
        LEFT JOIN modulo_crm.crm_exportacao_permissao p ON p.tenant_id = u.tenant_id
        AND p.usuario_id = u.id
      WHERE
        u.tenant_id = ${tenantId}::uuid
        AND u.id = ${usuarioId}::uuid
    `;

    return linha;
  });
}

/**
 * Rótulo de uma opção de lista pela chave (o status é por pipeline). Sem
 * opção (apagada), sai a chave.
 *
 * @param {string} tenantId
 * @param {string} tipo
 * @param {Prisma.Sql} chave
 * @param {Prisma.Sql | null} [pipeline]
 */
const rotuloDaOpcao = (tenantId, tipo, chave, pipeline = null) => Prisma.sql`COALESCE((
  SELECT o.label FROM modulo_crm.crm_option o
  WHERE o.tenant_id = ${tenantId}::uuid AND o.kind = ${tipo} AND o.key = ${chave}
    ${pipeline ? Prisma.sql`AND o.pipeline_id = ${pipeline}` : Prisma.empty}
  LIMIT 1
), ${chave})`;

/**
 * Pessoa e oportunidade ativas (sem arquivo nem lixeira), fora dos pipelines
 * ocultos ao papel.
 *
 * @param {string[]} ocultos
 */
const oportunidadeAtiva = (ocultos) => Prisma.sql`
  d.deleted_at IS NULL AND d.archived_at IS NULL
  AND l.deleted_at IS NULL AND l.archived_at IS NULL
  AND NOT (d.pipeline_id = ANY(${ocultos}::uuid[]))
`;

/**
 * @typedef {{
 *   pipelineId?: string, status?: string, situacao?: string, responsavelId?: string,
 *   criadoDe?: Date, criadoAte?: Date,
 * }} FiltroOportunidades
 */

/**
 * Oportunidades para a planilha, com a contagem (para o limite de linhas).
 *
 * @param {string} tenantId
 * @param {FiltroOportunidades} filtro
 * @param {{ ocultos: string[], limite: number }} opcoes
 */
export function buscarOportunidadesParaExportar(tenantId, filtro, { ocultos, limite }) {
  const condicoes = [Prisma.sql`d.tenant_id = ${tenantId}::uuid`, oportunidadeAtiva(ocultos)];

  if (filtro.pipelineId) {
    condicoes.push(Prisma.sql`d.pipeline_id = ${filtro.pipelineId}::uuid`);
  }

  if (filtro.status) {
    condicoes.push(Prisma.sql`d.status = ${filtro.status}`);
  }

  if (filtro.situacao) {
    condicoes.push(Prisma.sql`d.status_category = ${filtro.situacao}`);
  }

  if (filtro.responsavelId) {
    condicoes.push(Prisma.sql`d.owner_id = ${filtro.responsavelId}::uuid`);
  }

  if (filtro.criadoDe) {
    condicoes.push(Prisma.sql`d.created_at >= ${filtro.criadoDe}`);
  }

  if (filtro.criadoAte) {
    condicoes.push(Prisma.sql`d.created_at <= ${filtro.criadoAte}`);
  }

  const onde = Prisma.join(condicoes, ' AND ');

  return getTenantClient(tenantId, async (tx) => {
    const itens = await tx.$queryRaw`
      SELECT
        d.title AS titulo,
        l.nome AS pessoa_nome,
        l.email AS pessoa_email,
        l.telefone AS pessoa_telefone,
        p.name AS pipeline,
        ${rotuloDaOpcao(tenantId, TIPOS_LISTA.STATUS, Prisma.sql`d.status`, Prisma.sql`d.pipeline_id`)} AS etapa,
        d.status_category AS situacao,
        d.amount AS valor,
        d.expected_close_date AS previsao_fechamento,
        u.nome AS responsavel,
        ${rotuloDaOpcao(tenantId, TIPOS_LISTA.MOTIVO_PERDA, Prisma.sql`d.lost_reason`)} AS motivo_perda,
        d.created_at AS criada_em,
        d.won_at AS ganha_em,
        d.lost_at AS perdida_em
      FROM
        modulo_crm.crm_deal d
        JOIN modulo_crm.crm_pipeline p ON p.tenant_id = d.tenant_id
        AND p.id = d.pipeline_id
        JOIN modulo_crm.leads l ON l.tenant_id = d.tenant_id
        AND l.id = d.lead_id
        LEFT JOIN usuarios u ON u.tenant_id = d.tenant_id
        AND u.id = d.owner_id
      WHERE
        ${onde}
      ORDER BY
        d.created_at,
        d.id
      LIMIT
        ${limite}
    `;
    const [{ total }] = await tx.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        modulo_crm.crm_deal d
        JOIN modulo_crm.leads l ON l.tenant_id = d.tenant_id
        AND l.id = d.lead_id
      WHERE
        ${onde}
    `;

    return { itens, total };
  });
}

/**
 * @typedef {{
 *   tipo?: string, situacao?: string, autorId?: string, agendadaDe?: Date, agendadaAte?: Date,
 * }} FiltroTarefas
 */

/**
 * Tarefas para a planilha: só as de pessoa ativa e visível ao papel.
 *
 * @param {string} tenantId
 * @param {FiltroTarefas} filtro
 * @param {{ ocultos: string[], limite: number, concluida: string }} opcoes
 */
export function buscarTarefasParaExportar(tenantId, filtro, { ocultos, limite, concluida }) {
  const condicoes = [
    Prisma.sql`a.tenant_id = ${tenantId}::uuid`,
    Prisma.sql`l.deleted_at IS NULL AND l.archived_at IS NULL`,
  ];

  if (ocultos.length > 0) {
    condicoes.push(condicaoPessoaVisivel(ocultos));
  }

  if (filtro.tipo) {
    condicoes.push(Prisma.sql`a.tipo = ${filtro.tipo}`);
  }

  if (filtro.situacao) {
    condicoes.push(
      filtro.situacao === concluida
        ? Prisma.sql`a.concluida_em IS NOT NULL`
        : Prisma.sql`a.concluida_em IS NULL`,
    );
  }

  if (filtro.autorId) {
    condicoes.push(Prisma.sql`a.autor_id = ${filtro.autorId}::uuid`);
  }

  if (filtro.agendadaDe) {
    condicoes.push(Prisma.sql`a.agendada_para >= ${filtro.agendadaDe}`);
  }

  if (filtro.agendadaAte) {
    condicoes.push(Prisma.sql`a.agendada_para <= ${filtro.agendadaAte}`);
  }

  const onde = Prisma.join(condicoes, ' AND ');

  return getTenantClient(tenantId, async (tx) => {
    const itens = await tx.$queryRaw`
      SELECT
        ${rotuloDaOpcao(tenantId, TIPOS_LISTA.TIPO_ATIVIDADE, Prisma.sql`a.tipo`)} AS tipo,
        a.titulo,
        a.notas,
        l.nome AS pessoa_nome,
        a.agendada_para,
        a.concluida_em,
        u.nome AS autor,
        a.created_at AS criada_em
      FROM
        modulo_crm.crm_activity a
        JOIN modulo_crm.leads l ON l.tenant_id = a.tenant_id
        AND l.id = a.lead_id
        LEFT JOIN usuarios u ON u.tenant_id = a.tenant_id
        AND u.id = a.autor_id
      WHERE
        ${onde}
      ORDER BY
        a.created_at,
        a.id
      LIMIT
        ${limite}
    `;
    const [{ total }] = await tx.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        modulo_crm.crm_activity a
        JOIN modulo_crm.leads l ON l.tenant_id = a.tenant_id
        AND l.id = a.lead_id
      WHERE
        ${onde}
    `;

    return { itens, total };
  });
}
