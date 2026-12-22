/**
 * @file ADAPTER: notas internas da conversa (S2-G03, INB-06; migration 0196), sempre pela RLS do
 * tenant. É a única leitora e gravadora de `notas_internas`: nenhum adapter de envio, de canal ou
 * do bot importa este arquivo. Regras (visibilidade, menção) ficam no service.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { LIMITES_DAS_NOTAS } from '../constants.js';

const PRIMEIRA_LINHA = 0;

/**
 * @typedef {{
 *   id: string, conversaId: string, texto: string, mencoes: string[],
 *   mencionados: { id: string, nome: string }[], criadaEm: string,
 *   autor: { id: string, nome: string | null } | null, editadaEm: string | null,
 * }} NotaInterna
 */

/**
 * As notas mais recentes da conversa (até o limite), da mais antiga para a mais nova.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<NotaInterna[]>}
 */
export function listarNotas(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        n.id::text AS id,
        n.conversa_id::text AS "conversaId",
        n.texto,
        coalesce(n.mencoes::TEXT[], '{}') AS mencoes,
        (
          SELECT
            coalesce(
              json_agg(
                json_build_object('id', m.id::text, 'nome', m.nome)
                ORDER BY
                  m.nome,
                  m.id
              ),
              '[]'::json
            )
          FROM
            public.usuarios m
          WHERE
            m.tenant_id = n.tenant_id
            AND m.id = ANY (n.mencoes)
        ) AS mencionados,
        n.created_at AS "criadaEm",
        n.editada_em AS "editadaEm",
        u.id::text AS "autorId",
        u.nome AS "autorNome"
      FROM
        modulo_atendimento.notas_internas n
        LEFT JOIN public.usuarios u ON u.tenant_id = n.tenant_id
        AND u.id = n.autor_id
      WHERE
        n.tenant_id = ${tenantId}::uuid
        AND n.conversa_id = ${conversaId}::uuid
      ORDER BY
        n.created_at DESC,
        n.id DESC
      LIMIT
        ${LIMITES_DAS_NOTAS.NOTAS_POR_LEITURA}
    `;

    return linhas.reverse().map(paraNota);
  });
}

/**
 * Grava a nota.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, autorId: string, texto: string, mencoes: string[] }} nota
 * @returns {Promise<NotaInterna>}
 */
export function gravarNota(tenantId, { conversaId, autorId, texto, mencoes }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH
        nova AS (
          INSERT INTO
            modulo_atendimento.notas_internas (tenant_id, conversa_id, autor_id, texto, mencoes)
          VALUES
            (${tenantId}::uuid, ${conversaId}::uuid, ${autorId}::uuid, ${texto}, ${mencoes}::UUID[])
          RETURNING
            id,
            conversa_id,
            autor_id,
            tenant_id,
            texto,
            mencoes,
            created_at
        )
      SELECT
        n.id::text AS id,
        n.conversa_id::text AS "conversaId",
        n.texto,
        n.mencoes::TEXT[] AS mencoes,
        (
          SELECT
            coalesce(
              json_agg(
                json_build_object('id', m.id::text, 'nome', m.nome)
                ORDER BY
                  m.nome,
                  m.id
              ),
              '[]'::json
            )
          FROM
            public.usuarios m
          WHERE
            m.tenant_id = n.tenant_id
            AND m.id = ANY (n.mencoes)
        ) AS mencionados,
        n.created_at AS "criadaEm",
        u.id::text AS "autorId",
        u.nome AS "autorNome"
      FROM
        nova n
        LEFT JOIN public.usuarios u ON u.tenant_id = n.tenant_id
        AND u.id = n.autor_id
    `;

    return paraNota(linhas[PRIMEIRA_LINHA]);
  });
}

/**
 * Dos ids pedidos, os usuários ATIVOS deste tenant que podem receber conversa (DONO e OPERADOR).
 * Id de outro tenant ou inexistente simplesmente não volta.
 *
 * @param {string} tenantId
 * @param {string[]} ids
 * @param {readonly string[]} papeis
 * @returns {Promise<{ id: string, nome: string, papel: string }[]>}
 */
export function buscarColegasAtivos(tenantId, ids, papeis) {
  if (ids.length === 0) {
    return Promise.resolve([]);
  }

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        u.id::text AS id,
        u.nome,
        u.role AS papel
      FROM
        public.usuarios u
      WHERE
        u.tenant_id = ${tenantId}::uuid
        AND u.id = ANY (${ids}::UUID[])
        AND u.ativo = TRUE
        AND u.role = ANY (${[...papeis]}::TEXT[])
    `,
  );
}

/**
 * Uma nota da conversa (`null`: não existe nesta conversa).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {string} notaId
 * @returns {Promise<NotaInterna | null>}
 */
export function buscarNota(tenantId, conversaId, notaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        n.id::text AS id,
        n.conversa_id::text AS "conversaId",
        n.texto,
        n.mencoes::TEXT[] AS mencoes,
        (
          SELECT
            coalesce(
              json_agg(
                json_build_object('id', m.id::text, 'nome', m.nome)
                ORDER BY
                  m.nome,
                  m.id
              ),
              '[]'::json
            )
          FROM
            public.usuarios m
          WHERE
            m.tenant_id = n.tenant_id
            AND m.id = ANY (n.mencoes)
        ) AS mencionados,
        n.created_at AS "criadaEm",
        n.editada_em AS "editadaEm",
        u.id::text AS "autorId",
        u.nome AS "autorNome"
      FROM
        modulo_atendimento.notas_internas n
        LEFT JOIN public.usuarios u ON u.tenant_id = n.tenant_id
        AND u.id = n.autor_id
      WHERE
        n.tenant_id = ${tenantId}::uuid
        AND n.conversa_id = ${conversaId}::uuid
        AND n.id = ${notaId}::uuid
    `;

    return linhas[PRIMEIRA_LINHA] ? paraNota(linhas[PRIMEIRA_LINHA]) : null;
  });
}

/**
 * Troca o texto da nota, guardando a versão anterior, numa transação com a linha travada. Só grava
 * se `editadaEm` ainda é o que o autor leu; senão devolve `false`. O novo instante vai em
 * milissegundos, para voltar igual do navegador.
 *
 * @param {string} tenantId
 * @param {{ notaId: string, autorId: string, editadaEm: string | null, texto: string,
 *   mencoes: string[] }} edicao
 * @returns {Promise<boolean>}
 */
export function editarTextoDaNota(tenantId, { notaId, autorId, editadaEm, texto, mencoes }) {
  return getTenantClient(tenantId, async (tx) => {
    const [atual] = /** @type {{ editadaEm: Date | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          editada_em AS "editadaEm"
        FROM
          modulo_atendimento.notas_internas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${notaId}::uuid
          AND autor_id = ${autorId}::uuid
        FOR UPDATE
      `
    );
    const lida = editadaEm ? new Date(editadaEm).getTime() : null;

    if (!atual || (atual.editadaEm?.getTime() ?? null) !== lida) {
      return false;
    }

    await tx.$executeRaw`
      WITH
        anterior AS (
          SELECT
            id,
            tenant_id,
            texto,
            mencoes,
            coalesce(editada_em, created_at) AS escrita_em
          FROM
            modulo_atendimento.notas_internas
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ${notaId}::uuid
        )
      INSERT INTO
        modulo_atendimento.notas_internas_versoes (tenant_id, nota_id, texto, mencoes, escrita_em, substituida_em)
      SELECT
        tenant_id,
        id,
        texto,
        mencoes,
        escrita_em,
        date_trunc('milliseconds', clock_timestamp())
      FROM
        anterior
    `;

    await tx.$executeRaw`
      UPDATE modulo_atendimento.notas_internas
      SET
        texto = ${texto},
        mencoes = ${mencoes}::UUID[],
        editada_em = date_trunc('milliseconds', clock_timestamp())
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${notaId}::uuid
    `;

    return true;
  });
}

/**
 * As versões anteriores de uma nota, da mais antiga para a mais nova.
 *
 * @param {string} tenantId
 * @param {string} notaId
 */
export function listarVersoes(tenantId, notaId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        v.id::text AS id,
        v.texto,
        (
          SELECT
            coalesce(
              json_agg(
                json_build_object('id', m.id::text, 'nome', m.nome)
                ORDER BY
                  m.nome,
                  m.id
              ),
              '[]'::json
            )
          FROM
            public.usuarios m
          WHERE
            m.tenant_id = v.tenant_id
            AND m.id = ANY (v.mencoes)
        ) AS mencionados,
        v.escrita_em AS "escritaEm",
        v.substituida_em AS "substituidaEm"
      FROM
        modulo_atendimento.notas_internas_versoes v
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.nota_id = ${notaId}::uuid
      ORDER BY
        v.substituida_em,
        v.id
    `,
  );
}

/** @param {Record<string, any>} linha */
function paraNota(linha) {
  return {
    id: linha.id,
    conversaId: linha.conversaId,
    texto: linha.texto,
    mencoes: linha.mencoes ?? [],
    mencionados: linha.mencionados ?? [],
    criadaEm: new Date(linha.criadaEm).toISOString(),
    editadaEm: linha.editadaEm ? new Date(linha.editadaEm).toISOString() : null,
    autor: linha.autorId ? { id: linha.autorId, nome: linha.autorNome ?? null } : null,
  };
}
