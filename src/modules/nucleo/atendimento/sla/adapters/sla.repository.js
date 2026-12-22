/**
 * @file ADAPTER: a configuração do prazo (0211), as conversas esperando a primeira resposta de uma
 * pessoa e a devolução condicional à fila. "Esperando": aberta, não adiada, contato não bloqueado,
 * nenhuma pessoa respondeu (desde o transbordo ou a devolução ao bot, se houve) e há um
 * transbordo pendente ou uma mensagem do cliente sem resposta (do bot ou de alguém; automação não
 * conta como resposta).
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { eventoConversaAtribuida } from '#modules/nucleo/atendimento/eventos/payloads.js';

/**
 * @typedef {import('../regras.js').Espera} Espera
 */

/**
 * A linha da configuração; `null` se o dono nunca gravou.
 *
 * @param {string} tenantId
 */
export function lerConfigDoSla(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          prazo_minutos::int AS "prazoMinutos",
          reencaminhar,
          max_reencaminhamentos::int AS "maxReencaminhamentos",
          ativo_desde AS "ativoDesde",
          reencaminhar_desde AS "reencaminharDesde"
        FROM
          modulo_atendimento.sla_config
        WHERE
          tenant_id = ${tenantId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Grava a configuração. `ativo_desde` e `reencaminhar_desde` só mudam quando a chave liga (ou
 * desliga): trocar o número não reinicia a contagem.
 *
 * @param {string} tenantId
 * @param {{ prazoMinutos: number | null, reencaminhar: boolean, maxReencaminhamentos: number,
 *   usuarioId: string }} config
 */
export function gravarConfigDoSla(tenantId, config) {
  const { prazoMinutos, reencaminhar, maxReencaminhamentos, usuarioId } = config;

  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.sla_config AS c (
          tenant_id,
          prazo_minutos,
          reencaminhar,
          max_reencaminhamentos,
          ativo_desde,
          reencaminhar_desde,
          atualizado_por_id
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${prazoMinutos}::smallint,
          ${reencaminhar},
          ${maxReencaminhamentos}::smallint,
          CASE
            WHEN ${prazoMinutos}::smallint IS NULL THEN NULL
            ELSE CURRENT_TIMESTAMP
          END,
          CASE
            WHEN ${reencaminhar} THEN CURRENT_TIMESTAMP
          END,
          ${usuarioId}::uuid
        )
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        prazo_minutos = EXCLUDED.prazo_minutos,
        reencaminhar = EXCLUDED.reencaminhar,
        max_reencaminhamentos = EXCLUDED.max_reencaminhamentos,
        ativo_desde = CASE
          WHEN EXCLUDED.prazo_minutos IS NULL THEN NULL
          ELSE COALESCE(c.ativo_desde, CURRENT_TIMESTAMP)
        END,
        reencaminhar_desde = CASE
          WHEN NOT EXCLUDED.reencaminhar THEN NULL
          ELSE COALESCE(c.reencaminhar_desde, CURRENT_TIMESTAMP)
        END,
        atualizado_por_id = EXCLUDED.atualizado_por_id,
        updated_at = CURRENT_TIMESTAMP
    `;
  });
}

/** Saída que responde o cliente: a do bot ou a de uma pessoa, e que não falhou. */
const SAIDA_VALIDA = Prisma.sql`
  s.direcao = 'saida'
  AND s.status_entrega <> 'falhou'
  AND s.envio_estado IS DISTINCT FROM 'falhou'
  AND s.tipo_envio IS DISTINCT FROM 'automacao'
`;

/**
 * @param {string} tenantId
 * @param {Prisma.Sql} filtro  condição sobre `v`
 * @param {number} limite
 */
const consultaDasEsperas = (tenantId, filtro, limite) => Prisma.sql`
  SELECT
    v.id::text AS "conversaId",
    e.desde AT TIME ZONE 'UTC' AS desde,
    v.usuario_atribuido_id::text AS "responsavelId",
    (
      SELECT
        max(h.created_at)
      FROM
        modulo_atendimento.conversa_eventos h
      WHERE
        h.tenant_id = v.tenant_id
        AND h.conversa_id = v.id
        AND h.para_usuario_id = v.usuario_atribuido_id
    ) AS "atribuidaEm",
    r.total AS reencaminhamentos,
    r.anteriores
  FROM
    modulo_atendimento.conversas v
    JOIN modulo_atendimento.contatos_canal ct ON ct.tenant_id = v.tenant_id
    AND ct.id = v.contato_id
    CROSS JOIN LATERAL (
      SELECT
        COALESCE(
          v.aguardando_humano_desde,
          (
            SELECT
              min(m.created_at)
            FROM
              modulo_atendimento.mensagens m
            WHERE
              m.tenant_id = v.tenant_id
              AND m.conversa_id = v.id
              AND m.direcao = 'entrada'
              AND m.created_at > COALESCE(v.bot_devolvido_em, '-infinity'::timestamp)
              AND m.created_at > COALESCE(
                (
                  SELECT
                    max(s.created_at)
                  FROM
                    modulo_atendimento.mensagens s
                  WHERE
                    s.tenant_id = v.tenant_id
                    AND s.conversa_id = v.id
                    AND ${SAIDA_VALIDA}
                ),
                '-infinity'::timestamp
              )
          )
        ) AS desde
    ) e
    CROSS JOIN LATERAL (
      SELECT
        count(*)::int AS total,
        COALESCE(
          array_agg(h.de_usuario_id::text) FILTER (
            WHERE
              h.de_usuario_id IS NOT NULL
          ),
          ARRAY[]::TEXT[]
        ) AS anteriores
      FROM
        modulo_atendimento.conversa_eventos h
      WHERE
        h.tenant_id = v.tenant_id
        AND h.conversa_id = v.id
        AND h.tipo = 'reencaminhamento'
        AND h.created_at >= e.desde AT TIME ZONE 'UTC'
    ) r
  WHERE
    v.tenant_id = ${tenantId}::uuid
    AND v.status <> 'resolvida'
    AND v.situacao <> 'adiada'
    AND ct.bloqueado_em IS NULL
    AND e.desde IS NOT NULL
    AND NOT EXISTS (
      SELECT
        1
      FROM
        modulo_atendimento.mensagens s
      WHERE
        s.tenant_id = v.tenant_id
        AND s.conversa_id = v.id
        AND ${SAIDA_VALIDA}
        AND s.usuario_id IS NOT NULL
        AND s.created_at >= COALESCE(v.aguardando_humano_desde, v.bot_devolvido_em, '-infinity'::timestamp)
    )
    AND ${filtro}
  ORDER BY
    e.desde DESC
  LIMIT
    ${limite}::int
`;

/**
 * As esperas entre as conversas pedidas (selo do inbox).
 *
 * @param {string} tenantId
 * @param {string[]} conversaIds
 * @returns {Promise<Espera[]>}
 */
export function listarEsperasDasConversas(tenantId, conversaIds) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw(
      consultaDasEsperas(
        tenantId,
        Prisma.sql`v.id = ANY (${conversaIds}::UUID[])`,
        conversaIds.length,
      ),
    ),
  );
}

/**
 * As esperas do tenant com atividade a partir de `desde` (varredura).
 *
 * @param {string} tenantId
 * @param {{ desde: Date, limite: number }} filtro
 * @returns {Promise<Espera[]>}
 */
export function listarEsperas(tenantId, { desde, limite }) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw(
      consultaDasEsperas(
        tenantId,
        Prisma.sql`COALESCE(v.ultima_mensagem_em, v.created_at) >= ${desde.toISOString()}::timestamptz AT TIME ZONE 'UTC'`,
        limite,
      ),
    ),
  );
}

/** @param {Date | null} data */
const instante = (data) => data?.getTime() ?? null;

/**
 * Devolve a conversa à fila SÓ se nada mudou desde a leitura: trava a conversa (o `FOR UPDATE`
 * espera qualquer mensagem sendo gravada nela), relê a espera num comando novo e confere o mesmo
 * dono, a mesma entrega, ainda sem resposta e abaixo do máximo. Grava o histórico e o
 * `conversa.atribuida` (sem responsável) na mesma transação. Duas varreduras: só uma grava.
 *
 * @param {string} tenantId
 * @param {{ espera: Espera, maximo: number, nota: string }} pedido
 * @returns {Promise<boolean>}
 */
export function devolverAFila(tenantId, { espera, maximo, nota }) {
  const { conversaId, responsavelId } = espera;

  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        1
      FROM
        modulo_atendimento.conversas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
      FOR UPDATE
    `;

    const [atual] = /** @type {Espera[]} */ (
      await tx.$queryRaw(consultaDasEsperas(tenantId, Prisma.sql`v.id = ${conversaId}::uuid`, 1))
    );

    if (
      !atual ||
      atual.responsavelId !== responsavelId ||
      instante(atual.desde) !== instante(espera.desde) ||
      instante(atual.atribuidaEm) !== instante(espera.atribuidaEm) ||
      atual.reencaminhamentos >= maximo
    ) {
      return false;
    }

    const devolvidas = await tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        usuario_atribuido_id = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
        AND usuario_atribuido_id = ${responsavelId}::uuid
    `;

    if (devolvidas === 0) {
      return false;
    }

    const [evento] = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.conversa_eventos (tenant_id, conversa_id, tipo, de_usuario_id, nota)
        VALUES
          (${tenantId}::uuid, ${conversaId}::uuid, 'reencaminhamento', ${responsavelId}::uuid, ${nota})
        RETURNING
          id::text AS id
      `
    );

    await publicarEventos(tx, tenantId, [
      eventoConversaAtribuida({
        conversaId,
        historicoId: evento.id,
        modo: 'reencaminhamento',
        responsavelId: null,
        responsavelAnteriorId: responsavelId,
        autorId: null,
      }),
    ]);

    return true;
  });
}
