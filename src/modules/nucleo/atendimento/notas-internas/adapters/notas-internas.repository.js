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
 *   autor: { id: string, nome: string | null } | null,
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

/** @param {Record<string, any>} linha */
function paraNota(linha) {
  return {
    id: linha.id,
    conversaId: linha.conversaId,
    texto: linha.texto,
    mencoes: linha.mencoes ?? [],
    mencionados: linha.mencionados ?? [],
    criadaEm: new Date(linha.criadaEm).toISOString(),
    autor: linha.autorId ? { id: linha.autorId, nome: linha.autorNome ?? null } : null,
  };
}
