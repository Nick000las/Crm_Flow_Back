/**
 * @file ADAPTER: dono da conversa, destinos possíveis e histórico de atribuições (S1-E03). A
 * troca de dono é um UPDATE condicional ao dono lido: quando duas pessoas disputam, só uma grava.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { eventoConversaAtribuida } from '#modules/nucleo/atendimento/eventos/payloads.js';

import { HISTORICO_LIMITE, PAPEIS_QUE_RECEBEM_CONVERSA } from '../atribuicao.constants.js';

const PRIMEIRA_LINHA = 0;

/**
 * O dono atual da conversa, ou `null` se ela não existe no tenant.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<{ responsavelId: string | null } | null>}
 */
export function buscarDonoDaConversa(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        usuario_atribuido_id::text AS "responsavelId"
      FROM
        modulo_atendimento.conversas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
    `;

    return linhas[PRIMEIRA_LINHA]
      ? { responsavelId: linhas[PRIMEIRA_LINHA].responsavelId ?? null }
      : null;
  });
}

/**
 * Usuário ativo do tenant que pode receber conversa (DONO ou OPERADOR).
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @returns {Promise<boolean>}
 */
export function usuarioPodeReceber(tenantId, usuarioId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        1 AS ok
      FROM
        public.usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${usuarioId}::uuid
        AND ativo = TRUE
        AND role = ANY (${[...PAPEIS_QUE_RECEBEM_CONVERSA]}::TEXT[])
    `;

    return linhas.length > 0;
  });
}

/**
 * Os usuários que podem receber conversa, por nome.
 *
 * @param {string} tenantId
 * @returns {Promise<{ id: string, nome: string, papel: string }[]>}
 */
export function listarDestinosPossiveis(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$queryRaw`
        SELECT
          id::text AS id,
          nome,
          role AS papel
        FROM
          public.usuarios
        WHERE
          tenant_id = ${tenantId}::uuid
          AND ativo = TRUE
          AND role = ANY (${[...PAPEIS_QUE_RECEBEM_CONVERSA]}::TEXT[])
        ORDER BY
          nome,
          id
      `,
  );
}

/**
 * Troca o dono SÓ se ele ainda é `esperadoId` (`IS NOT DISTINCT FROM`, vale para `null`) e grava
 * o evento na mesma transação (o histórico e o `conversa.atribuida` do C1, S2-E01). Quem perde a
 * corrida não altera nada e recebe `gravou: false`.
 *
 * @param {string} tenantId
 * @param {{
 *   conversaId: string, esperadoId: string | null, paraUsuarioId: string, autorId: string,
 *   tipo: string, nota?: string
 * }} troca
 * @returns {Promise<{ gravou: boolean, eventoId?: string }>}
 */
export function trocarDono(tenantId, troca) {
  return getTenantClient(tenantId, async (tx) => {
    const trocadas = await tx.$queryRaw`
      UPDATE modulo_atendimento.conversas
      SET
        usuario_atribuido_id = ${troca.paraUsuarioId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${troca.conversaId}::uuid
        AND usuario_atribuido_id IS NOT DISTINCT FROM ${troca.esperadoId}::uuid
      RETURNING
        id
    `;

    if (trocadas.length === 0) {
      return { gravou: false };
    }

    const eventos = await tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.conversa_eventos (tenant_id, conversa_id, tipo, autor_id, de_usuario_id, para_usuario_id, nota)
      VALUES
        (
          ${tenantId}::uuid,
          ${troca.conversaId}::uuid,
          ${troca.tipo},
          ${troca.autorId}::uuid,
          ${troca.esperadoId}::uuid,
          ${troca.paraUsuarioId}::uuid,
          ${troca.nota ?? null}
        )
      RETURNING
        id::text AS id
    `;

    const eventoId = eventos[PRIMEIRA_LINHA].id;

    await publicarEventos(tx, tenantId, [
      eventoConversaAtribuida({
        conversaId: troca.conversaId,
        historicoId: eventoId,
        modo: troca.tipo,
        responsavelId: troca.paraUsuarioId,
        responsavelAnteriorId: troca.esperadoId,
        autorId: troca.autorId,
      }),
    ]);

    return { gravou: true, eventoId };
  });
}

/**
 * O histórico da conversa, do mais antigo ao mais novo, com os nomes de quem está no tenant:
 * atribuições e transferências (`conversa_eventos`, 0095) e transbordos (`transbordos`, 0082,
 * S1-D04, `tipo = 'transbordo'` com gatilho, motivo e termo).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<Array<{
 *   id: string, tipo: string, criadoEm: Date, nota: string | null,
 *   autorId: string | null, autorNome: string | null,
 *   deUsuarioId: string | null, deNome: string | null,
 *   paraUsuarioId: string | null, paraNome: string | null,
 *   gatilho: string | null, motivo: string | null, termo: string | null
 * }>>}
 */
export function listarHistoricoDaConversa(tenantId, conversaId) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$queryRaw`
        SELECT
          e.id::text AS id,
          e.tipo,
          e.created_at AS "criadoEm",
          e.nota,
          e.autor_id::text AS "autorId",
          a.nome AS "autorNome",
          e.de_usuario_id::text AS "deUsuarioId",
          d.nome AS "deNome",
          e.para_usuario_id::text AS "paraUsuarioId",
          p.nome AS "paraNome",
          NULL::VARCHAR AS gatilho,
          NULL::VARCHAR AS motivo,
          NULL::VARCHAR AS termo
        FROM
          modulo_atendimento.conversa_eventos e
          LEFT JOIN public.usuarios a ON a.tenant_id = e.tenant_id
          AND a.id = e.autor_id
          LEFT JOIN public.usuarios d ON d.tenant_id = e.tenant_id
          AND d.id = e.de_usuario_id
          LEFT JOIN public.usuarios p ON p.tenant_id = e.tenant_id
          AND p.id = e.para_usuario_id
        WHERE
          e.tenant_id = ${tenantId}::uuid
          AND e.conversa_id = ${conversaId}::uuid
        UNION ALL
        SELECT
          t.id::text AS id,
          'transbordo' AS tipo,
          t.created_at AS "criadoEm",
          NULL AS nota,
          NULL AS "autorId",
          NULL AS "autorNome",
          NULL AS "deUsuarioId",
          NULL AS "deNome",
          NULL AS "paraUsuarioId",
          NULL AS "paraNome",
          t.gatilho,
          t.motivo,
          t.termo
        FROM
          modulo_atendimento.transbordos t
        WHERE
          t.tenant_id = ${tenantId}::uuid
          AND t.conversa_id = ${conversaId}::uuid
        ORDER BY
          "criadoEm",
          id
        LIMIT
          ${HISTORICO_LIMITE}
      `,
  );
}
