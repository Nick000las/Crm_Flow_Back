/**
 * @file SQL das regras versionadas (M8.1): `regra_tenant` e `regra_tenant_versao`. Tudo corre no
 * cliente do tenant (RLS) e dentro da transação do serviço.
 */
import { Prisma } from '@prisma/client';

const COLUNAS_DA_REGRA = Prisma.sql`
  id::text AS id, tipo, nome, rascunho, texto_original AS "textoOriginal", origem,
  versao_ativa AS "versaoAtiva", criada_por::text AS "criadaPor",
  created_at AS "createdAt", updated_at AS "updatedAt"
`;

const COLUNAS_DA_VERSAO = Prisma.sql`
  v.versao, v.dados, v.texto_original AS "textoOriginal", v.origem,
  v.restaurada_de AS "restauradaDe", v.criada_por::text AS "criadaPor",
  v.confirmada_por::text AS "confirmadaPor", v.criada_em AS "criadaEm"
`;

/**
 * Serializa as mudanças de regras do tenant (contagem do limite e nome único) sem travar
 * a tabela inteira.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 */
export function travarRegrasDoTenant(tx, tenantId) {
  return tx.$executeRaw`
    SELECT
      pg_advisory_xact_lock(hashtextextended (${`regras:${tenantId}`}, 0))
  `;
}

/** @param {import('@prisma/client').Prisma.TransactionClient} tx */
export async function contarRegras(tx) {
  const [{ total }] = await tx.$queryRaw`
    SELECT
      count(*)::int AS total
    FROM
      public.regra_tenant
    WHERE
      arquivada_em IS NULL
  `;

  return total;
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} nome
 * @param {string} [exceto]  id da regra que está sendo renomeada
 */
export async function existeNome(tx, nome, exceto) {
  const [{ existe }] = await tx.$queryRaw`
    SELECT
      EXISTS (
        SELECT
          1
        FROM
          public.regra_tenant
        WHERE
          arquivada_em IS NULL
          AND lower(nome) = lower(${nome})
          AND (
            ${exceto ?? null}::uuid IS NULL
            OR id <> ${exceto ?? null}::uuid
          )
      ) AS existe
  `;

  return existe;
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {{ tenantId: string, tipo: string, nome: string, rascunho: unknown,
 *   textoOriginal: string | null, origem: string, usuarioId: string }} regra
 */
export async function inserirRegra(tx, regra) {
  const [criada] = await tx.$queryRaw`
    INSERT INTO
      public.regra_tenant (tenant_id, tipo, nome, rascunho, texto_original, origem, criada_por)
    VALUES
      (
        ${regra.tenantId}::uuid,
        ${regra.tipo},
        ${regra.nome},
        ${JSON.stringify(regra.rascunho)}::jsonb,
        ${regra.textoOriginal},
        ${regra.origem},
        ${regra.usuarioId}::uuid
      )
    RETURNING
      ${COLUNAS_DA_REGRA}
  `;

  return criada;
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} id
 * @param {{ travar?: boolean }} [opcoes]  `travar`: `FOR UPDATE`, para quem vai mudar a regra
 */
export async function buscarRegra(tx, id, { travar = false } = {}) {
  const [regra] = await tx.$queryRaw`
    SELECT
      ${COLUNAS_DA_REGRA}
    FROM
      public.regra_tenant
    WHERE
      id = ${id}::uuid
      AND arquivada_em IS NULL ${travar ? Prisma.sql`FOR UPDATE` : Prisma.empty}
  `;

  return regra ?? null;
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string | undefined} tipo
 */
export function listarRegras(tx, tipo) {
  return tx.$queryRaw`
    SELECT
      ${COLUNAS_DA_REGRA}
    FROM
      public.regra_tenant
    WHERE
      arquivada_em IS NULL
      AND (
        ${tipo ?? null}::text IS NULL
        OR tipo = ${tipo ?? null}
      )
    ORDER BY
      lower(nome),
      id
  `;
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} id
 * @param {{ nome: string, rascunho: unknown, textoOriginal: string | null, origem: string }} mudanca
 */
export async function gravarRascunho(tx, id, mudanca) {
  const [regra] = await tx.$queryRaw`
    UPDATE public.regra_tenant
    SET
      nome = ${mudanca.nome},
      rascunho = ${JSON.stringify(mudanca.rascunho)}::jsonb,
      texto_original = ${mudanca.textoOriginal},
      origem = ${mudanca.origem}
    WHERE
      id = ${id}::uuid
    RETURNING
      ${COLUNAS_DA_REGRA}
  `;

  return regra;
}

/**
 * Grava a versão seguinte (numerada sob o `FOR UPDATE` da regra) e a torna a ativa.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {{ tenantId: string, regraId: string, dados: unknown, textoOriginal: string | null,
 *   origem: string, restauradaDe: number | null, criadaPor: string | null, confirmadaPor: string }} versao
 */
export async function ativarNovaVersao(tx, versao) {
  const [{ numero }] = await tx.$queryRaw`
    SELECT
      COALESCE(max(versao), 0) + 1 AS numero
    FROM
      public.regra_tenant_versao
    WHERE
      regra_id = ${versao.regraId}::uuid
  `;

  await tx.$executeRaw`
    INSERT INTO
      public.regra_tenant_versao (
        tenant_id,
        regra_id,
        versao,
        dados,
        texto_original,
        origem,
        restaurada_de,
        criada_por,
        confirmada_por
      )
    VALUES
      (
        ${versao.tenantId}::uuid,
        ${versao.regraId}::uuid,
        ${numero},
        ${JSON.stringify(versao.dados)}::jsonb,
        ${versao.textoOriginal},
        ${versao.origem},
        ${versao.restauradaDe},
        ${versao.criadaPor}::uuid,
        ${versao.confirmadaPor}::uuid
      )
  `;

  const [regra] = await tx.$queryRaw`
    UPDATE public.regra_tenant
    SET
      versao_ativa = ${numero},
      rascunho = NULL,
      texto_original = NULL
    WHERE
      id = ${versao.regraId}::uuid
    RETURNING
      ${COLUNAS_DA_REGRA}
  `;

  return regra;
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} regraId
 */
export async function contarVersoes(tx, regraId) {
  const [{ total }] = await tx.$queryRaw`
    SELECT
      count(*)::int AS total
    FROM
      public.regra_tenant_versao
    WHERE
      regra_id = ${regraId}::uuid
  `;

  return total;
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} regraId
 */
export function listarVersoes(tx, regraId) {
  return tx.$queryRaw`
    SELECT
      ${COLUNAS_DA_VERSAO}
    FROM
      public.regra_tenant_versao v
    WHERE
      v.regra_id = ${regraId}::uuid
    ORDER BY
      v.versao DESC
  `;
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} regraId
 * @param {number} numero
 */
export async function buscarVersao(tx, regraId, numero) {
  const [versao] = await tx.$queryRaw`
    SELECT
      ${COLUNAS_DA_VERSAO}
    FROM
      public.regra_tenant_versao v
    WHERE
      v.regra_id = ${regraId}::uuid
      AND v.versao = ${numero}
  `;

  return versao ?? null;
}

/**
 * Tira a regra de uso (vai para o arquivo); as versões ficam.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} id
 */
export function arquivarRegra(tx, id) {
  return tx.$executeRaw`
    UPDATE public.regra_tenant
    SET
      arquivada_em = now(),
      versao_ativa = NULL,
      rascunho = NULL
    WHERE
      id = ${id}::uuid
  `;
}

/**
 * A versão ativa de uma regra, com o tipo; nula se a regra não existe, foi arquivada ou
 * não tem versão ativa.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {{ id?: string, tipo?: string }} filtro
 */
export function lerAtivas(tx, { id, tipo }) {
  return tx.$queryRaw`
    SELECT
      r.id::text AS id,
      r.tipo,
      r.nome,
      v.versao,
      v.id::text AS "versaoId",
      v.dados
    FROM
      public.regra_tenant r
      JOIN public.regra_tenant_versao v ON v.tenant_id = r.tenant_id
      AND v.regra_id = r.id
      AND v.versao = r.versao_ativa
    WHERE
      r.arquivada_em IS NULL
      AND (
        ${id ?? null}::uuid IS NULL
        OR r.id = ${id ?? null}::uuid
      )
      AND (
        ${tipo ?? null}::text IS NULL
        OR r.tipo = ${tipo ?? null}
      )
    ORDER BY
      lower(r.nome),
      r.id
  `;
}
