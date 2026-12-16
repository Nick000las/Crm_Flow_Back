/**
 * @file ADAPTER: leituras e marcas do comportamento do bot (S2-G09): o id da Meta da mensagem
 * citada, as mensagens do bot nas janelas do anti-loop (para a resposta dividida) e a listagem,
 * a reserva e a soltura do "ainda está aí?" (`avisos_automaticos`, tipo `ainda_esta_ai`, 0201).
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { SO_COM_O_BOT } from '#modules/nucleo/atendimento/bot/adapters/avisos-automaticos.repository.js';

import { AINDA_ESTA_AI } from '../constants.js';

const { TIPO } = AINDA_ESTA_AI;

/** O contato da conversa `v` foi bloqueado pela equipe (S2-G08). */
const CONTATO_BLOQUEADO = Prisma.sql`
  EXISTS (
    SELECT
      1
    FROM
      modulo_atendimento.contatos_canal ct
    WHERE
      ct.tenant_id = v.tenant_id
      AND ct.id = v.contato_id
      AND ct.bloqueado_em IS NOT NULL
  )
`;

/** Já houve "ainda está aí?" na conversa `v` no período (um por conversa, nunca repete). */
const JA_REENGAJADA = Prisma.sql`
  EXISTS (
    SELECT
      1
    FROM
      modulo_atendimento.avisos_automaticos a
    WHERE
      a.tenant_id = v.tenant_id
      AND a.conversa_id = v.id
      AND a.tipo = ${TIPO}
      AND a.created_at >= CURRENT_TIMESTAMP - make_interval(secs => ${AINDA_ESTA_AI.PERIODO_SEGUNDOS})
  )
`;

/**
 * O id da Meta (`external_id`) de uma mensagem recebida da conversa: é o que vai no campo de
 * contexto da resposta citada. `null` sem id (ainda não confirmada) ou de outra conversa.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string }} pedido
 * @returns {Promise<string | null>}
 */
export function lerIdExternoDaMensagem(tenantId, { conversaId, mensagemId }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ externo: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          external_id AS externo
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${mensagemId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND direcao = 'entrada'
      `
    );

    return linhas[0]?.externo ?? null;
  });
}

/**
 * Mensagens do bot entregues (ou na fila) na conversa nas janelas do anti-loop (S1-C11) e no
 * dia: a mesma regra de contagem do anti-loop (`tipo_envio = 'ia'`, não falhada).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, curtaSegundos: number, longaSegundos: number,
 *   diaSegundos: number }} pedido
 * @returns {Promise<{ curta: number, longa: number, dia: number }>}
 */
export function contarMensagensDoBot(tenantId, pedido) {
  const { conversaId, curtaSegundos, longaSegundos, diaSegundos } = pedido;

  return getTenantClient(tenantId, async (tx) => {
    const [contagem] = /** @type {{ curta: number, longa: number, dia: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          count(*) FILTER (
            WHERE
              created_at >= CURRENT_TIMESTAMP - make_interval(secs => ${curtaSegundos})
          )::int AS curta,
          count(*) FILTER (
            WHERE
              created_at >= CURRENT_TIMESTAMP - make_interval(secs => ${longaSegundos})
          )::int AS longa,
          count(*)::int AS dia
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND direcao = 'saida'
          AND tipo_envio = 'ia'
          AND status_entrega <> 'falhou'
          AND envio_estado IS DISTINCT FROM 'falhou'
          AND created_at >= CURRENT_TIMESTAMP - make_interval(secs => ${diaSegundos})
      `
    );

    return { curta: contagem?.curta ?? 0, longa: contagem?.longa ?? 0, dia: contagem?.dia ?? 0 };
  });
}

/**
 * Conversas em que o cliente parou no meio de uma rotina (RESP-15): abertas, com o bot sozinho
 * (`autopilot`, sem humano, transbordo ou pausa), contato não bloqueado, a janela de 24 h ainda
 * aberta com folga, a última mensagem sendo do bot há `minutos` ou mais, a rotina mais recente da
 * conversa em andamento e nenhum "ainda está aí?" no período. A rodada é a última que entregou
 * resposta (vai na marca, para a auditoria).
 *
 * @param {string} tenantId
 * @param {{ minutos: number, agora: Date, limite: number }} filtro
 * @returns {Promise<{ conversaId: string, canalId: string, pessoaId: string | null,
 *   ultimaMensagemId: string, rodadaId: string | null }[]>}
 */
export function listarConversasParadasNaRotina(tenantId, { minutos, agora, limite }) {
  const instante = agora.toISOString();

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        v.id::text AS "conversaId",
        v.canal_id::text AS "canalId",
        v.lead_id::text AS "pessoaId",
        u.id::text AS "ultimaMensagemId",
        rb.id::text AS "rodadaId"
      FROM
        modulo_atendimento.conversas v
        CROSS JOIN LATERAL (
          SELECT
            m.id,
            m.direcao,
            m.tipo_envio,
            m.status_entrega,
            m.envio_estado,
            m.created_at
          FROM
            modulo_atendimento.mensagens m
          WHERE
            m.tenant_id = v.tenant_id
            AND m.conversa_id = v.id
          ORDER BY
            m.created_at DESC,
            m.id DESC
          LIMIT
            1
        ) u
        CROSS JOIN LATERAL (
          SELECT
            ru.situacao
          FROM
            modulo_atendimento.rotinas_uso ru
          WHERE
            ru.tenant_id = v.tenant_id
            AND ru.conversa_id = v.id
          ORDER BY
            ru.created_at DESC,
            ru.id DESC
          LIMIT
            1
        ) ru
        LEFT JOIN LATERAL (
          SELECT
            r.id
          FROM
            modulo_atendimento.rodadas_bot r
          WHERE
            r.tenant_id = v.tenant_id
            AND r.conversa_id = v.id
            AND r.resposta_mensagem_id IS NOT NULL
          ORDER BY
            r.created_at DESC,
            r.id DESC
          LIMIT
            1
        ) rb ON TRUE
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND ${SO_COM_O_BOT}
        AND NOT ${CONTATO_BLOQUEADO}
        AND v.janela_24h_expira_em > (${instante}::timestamptz + make_interval(mins => ${AINDA_ESTA_AI.FOLGA_DA_JANELA_MINUTOS}::int)) AT TIME ZONE 'UTC'
        AND u.direcao = 'saida'
        AND u.tipo_envio = 'ia'
        AND u.status_entrega <> 'falhou'
        AND u.envio_estado IS DISTINCT FROM 'falhou'
        AND u.created_at <= (${instante}::timestamptz - make_interval(mins => ${minutos}::int)) AT TIME ZONE 'UTC'
        AND ru.situacao IN (${Prisma.join(AINDA_ESTA_AI.ROTINA_EM_ANDAMENTO)})
        AND NOT ${JA_REENGAJADA}
      ORDER BY
        u.created_at,
        v.id
      LIMIT
        ${limite}::int
    `,
  );
}

/**
 * Marca o "ainda está aí?" antes do envio, só se a conversa ainda está como a listagem viu: bot
 * sozinho, contato não bloqueado, a última mensagem ainda é a `chave` (o cliente não voltou) e
 * nenhum outro no período. A trava da conversa deixa a conferência e a marca juntas: duas
 * execuções do job nunca mandam duas. Com a rodada, a auditoria dela (`rodadas_bot.fontes`)
 * ganha `aindaEstaAi`. `false` se não marcou.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, chave: string, rodadaId: string | null }} pedido
 * @returns {Promise<boolean>}
 */
export function reservarAindaEstaAi(tenantId, { conversaId, chave, rodadaId }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`aviso_automatico:${tenantId}:${conversaId}`}, 0))
    `;

    const marcadas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.avisos_automaticos (tenant_id, conversa_id, rodada_id, tipo, chave)
        SELECT
          v.tenant_id,
          v.id,
          ${rodadaId}::uuid,
          ${TIPO},
          ${chave}
        FROM
          modulo_atendimento.conversas v
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id = ${conversaId}::uuid
          AND ${SO_COM_O_BOT}
          AND NOT ${CONTATO_BLOQUEADO}
          AND NOT ${JA_REENGAJADA}
          AND (
            SELECT
              m.id::text
            FROM
              modulo_atendimento.mensagens m
            WHERE
              m.tenant_id = v.tenant_id
              AND m.conversa_id = v.id
            ORDER BY
              m.created_at DESC,
              m.id DESC
            LIMIT
              1
          ) = ${chave}
        ON CONFLICT DO NOTHING
        RETURNING
          id::text
      `
    );

    if (marcadas.length === 0) {
      return false;
    }

    if (rodadaId) {
      await tx.$executeRaw`
        UPDATE modulo_atendimento.rodadas_bot
        SET
          fontes = COALESCE(fontes, '{}'::jsonb) || jsonb_build_object(
            'aindaEstaAi',
            jsonb_build_object('avisoId', ${marcadas[0].id}::text, 'em', CURRENT_TIMESTAMP)
          )
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${rodadaId}::uuid
      `;
    }

    return true;
  });
}

/**
 * O envio recusou o "ainda está aí?": solta a marca (e a auditoria da rodada); a próxima rodada
 * do job pode tentar de novo.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, chave: string, rodadaId: string | null }} pedido
 * @returns {Promise<void>}
 */
export function soltarAindaEstaAi(tenantId, { conversaId, chave, rodadaId }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      DELETE FROM modulo_atendimento.avisos_automaticos
      WHERE
        tenant_id = ${tenantId}::uuid
        AND conversa_id = ${conversaId}::uuid
        AND tipo = ${TIPO}
        AND chave = ${chave}
    `;

    if (rodadaId) {
      await tx.$executeRaw`
        UPDATE modulo_atendimento.rodadas_bot
        SET
          fontes = fontes - 'aindaEstaAi'
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${rodadaId}::uuid
      `;
    }
  });
}
