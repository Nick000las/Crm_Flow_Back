/**
 * @file ADAPTER: marcas contra repetição dos textos automáticos (`avisos_automaticos`, 0085) e
 * as leituras e escritas do encerramento por inatividade (S1-C09).
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { ORIGENS_DO_EVENTO } from '#modules/nucleo/atendimento/eventos/constants.js';
import { eventoConversaResolvida } from '#modules/nucleo/atendimento/eventos/payloads.js';

import { TIPOS_DE_AVISO_AUTOMATICO } from '../textos/constants.js';
import { SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO, TRANSBORDO_PENDENTE } from './humano-na-conversa.sql.js';

const { BOAS_VINDAS, INATIVIDADE } = TIPOS_DE_AVISO_AUTOMATICO;

/**
 * Reserva o texto para a rodada. Não reserva se outra rodada já o entregou (tem a mensagem de
 * saída), está enviando ou ainda decide: na mesma conversa com a mesma `chave` ou, com
 * `periodoDoContatoSegundos`, em qualquer conversa do contato no período. Boas-vindas só em
 * conversa sem nenhuma mensagem da empresa. O lock por conversa evita duas rodadas juntas.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, rodadaId: string, tipo: string, chave: string,
 *   periodoDoContatoSegundos?: number, posseSegundos: number }} pedido
 * @returns {Promise<boolean>}
 */
export function reservarAvisoAutomatico(tenantId, pedido) {
  const { conversaId, rodadaId, tipo, chave, posseSegundos } = pedido;
  const periodo = pedido.periodoDoContatoSegundos ?? 0;

  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`aviso_automatico:${tenantId}:${conversaId}`}, 0))
    `;

    const gravadas = await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.avisos_automaticos (tenant_id, conversa_id, rodada_id, tipo, chave)
      SELECT
        ${tenantId}::uuid,
        ${conversaId}::uuid,
        ${rodadaId}::uuid,
        ${tipo},
        ${chave}
      WHERE
        NOT EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.avisos_automaticos a
            JOIN modulo_atendimento.rodadas_bot r ON r.tenant_id = a.tenant_id
            AND r.id = a.rodada_id
          WHERE
            a.tenant_id = ${tenantId}::uuid
            AND a.tipo = ${tipo}
            AND a.rodada_id <> ${rodadaId}::uuid
            AND (
              r.resposta_mensagem_id IS NOT NULL
              OR r.estado = 'enviando'
              OR (
                r.estado = 'processando'
                AND r.tentativa_em >= CURRENT_TIMESTAMP - make_interval(secs => ${posseSegundos})
              )
            )
            AND (
              (
                a.conversa_id = ${conversaId}::uuid
                AND a.chave = ${chave}
              )
              OR (
                ${periodo}::int > 0
                AND a.created_at >= CURRENT_TIMESTAMP - make_interval(secs => ${periodo}::int)
                AND a.conversa_id IN (
                  SELECT
                    outra.id
                  FROM
                    modulo_atendimento.conversas esta
                    JOIN modulo_atendimento.conversas outra ON outra.tenant_id = esta.tenant_id
                    AND outra.contato_id = esta.contato_id
                  WHERE
                    esta.tenant_id = ${tenantId}::uuid
                    AND esta.id = ${conversaId}::uuid
                )
              )
            )
        )
        AND (
          ${tipo} <> ${BOAS_VINDAS}
          OR NOT EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.mensagens m
            WHERE
              m.tenant_id = ${tenantId}::uuid
              AND m.conversa_id = ${conversaId}::uuid
              AND m.direcao = 'saida'
          )
        )
      ON CONFLICT (tenant_id, rodada_id, tipo) DO UPDATE
      SET
        chave = EXCLUDED.chave
    `;

    return gravadas > 0;
  });
}

/**
 * A conversa `v` está aberta e com o bot sozinho: `autopilot` sem pausa (com prazo ou do
 * anti-loop), sem responsável, sem humano na conversa e sem transbordo pendente. Vale na
 * listagem e de novo na reserva do encerramento (e do "ainda está aí?", S2-G09).
 */
export const SO_COM_O_BOT = Prisma.sql`
  (
    v.status = 'aberta'
    AND v.modo_ia = 'autopilot'
    AND v.bot_pausado_ate IS NULL
    AND v.aguardando_humano_desde IS NULL
    AND v.usuario_atribuido_id IS NULL
    AND NOT ${SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO}
    AND NOT ${TRANSBORDO_PENDENTE}
    AND NOT EXISTS (
      SELECT
        1
      FROM
        modulo_atendimento.pausas_bot p
      WHERE
        p.tenant_id = v.tenant_id
        AND p.conversa_id = v.id
        AND p.retomada_em IS NULL
    )
  )
`;

/**
 * Conversas paradas esperando o cliente: abertas, com o bot sozinho (`autopilot`, sem humano,
 * transbordo ou pausa), janela de 24 h aberta e a última mensagem sendo do bot há `horas`.
 * "Humano na conversa" é o mesmo da rodada (S1-D07): saída humana ou transbordo pendente depois
 * da última devolução ao bot. Pausa com prazo deixa o modo `desativado` (fora daqui) até a
 * varredura do worker devolver o modo de antes.
 *
 * @param {string} tenantId
 * @param {{ horas: number, agora: Date, limite: number }} filtro
 * @returns {Promise<{ conversaId: string, canalId: string, pessoaId: string | null,
 *   janela: string, ultimaMensagemId: string }[]>}
 */
export function listarConversasInativas(tenantId, { horas, agora, limite }) {
  const instante = agora.toISOString();

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        v.id::text AS "conversaId",
        v.canal_id::text AS "canalId",
        v.lead_id::text AS "pessoaId",
        v.janela_24h_expira_em::text AS janela,
        u.id::text AS "ultimaMensagemId"
      FROM
        modulo_atendimento.conversas v
        CROSS JOIN LATERAL (
          SELECT
            m.id,
            m.direcao,
            m.tipo_envio,
            m.status_entrega,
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
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND ${SO_COM_O_BOT}
        AND v.janela_24h_expira_em > (${instante}::timestamptz AT TIME ZONE 'UTC')
        AND u.direcao = 'saida'
        AND u.tipo_envio = 'ia'
        AND u.status_entrega <> 'falhou'
        AND u.created_at <= (${instante}::timestamptz - make_interval(hours => ${horas}::int)) AT TIME ZONE 'UTC'
        AND NOT EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.avisos_automaticos a
          WHERE
            a.tenant_id = v.tenant_id
            AND a.conversa_id = v.id
            AND a.tipo = ${INATIVIDADE}
            AND a.chave = u.id::text
        )
      ORDER BY
        u.created_at,
        v.id
      LIMIT
        ${limite}::int
    `,
  );
}

/**
 * Marca o silêncio como tratado, só se a conversa ainda está como a listagem viu: com o bot
 * sozinho (`SO_COM_O_BOT`) e a última mensagem ainda sendo a `chave` (o cliente não escreveu, nem
 * ninguém respondeu, entre a listagem e aqui). `false` se mudou ou outra execução já marcou.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, chave: string }} pedido
 * @returns {Promise<boolean>}
 */
export function reservarEncerramento(tenantId, { conversaId, chave }) {
  return getTenantClient(tenantId, async (tx) => {
    const gravadas = await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.avisos_automaticos (tenant_id, conversa_id, tipo, chave)
      SELECT
        v.tenant_id,
        v.id,
        ${INATIVIDADE},
        ${chave}
      FROM
        modulo_atendimento.conversas v
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.id = ${conversaId}::uuid
        AND ${SO_COM_O_BOT}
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
      ON CONFLICT (tenant_id, conversa_id, chave)
      WHERE
        tipo = 'inatividade' DO NOTHING
    `;

    return gravadas > 0;
  });
}

/**
 * O envio recusou a mensagem: solta a marca (a próxima rodada tenta de novo).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, chave: string }} pedido
 */
export function soltarEncerramento(tenantId, { conversaId, chave }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        DELETE FROM modulo_atendimento.avisos_automaticos
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND tipo = ${INATIVIDADE}
          AND chave = ${chave}
      `,
  );
}

/**
 * Encerra (`resolvida`) a conversa, só se o cliente não escreveu desde a listagem (a janela
 * não mudou) e nenhum humano entrou. Encerrou: `conversa.resolvida` do C1 (S2-E01, origem
 * `inatividade`) na mesma transação.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, janela: string }} pedido
 * @returns {Promise<boolean>}
 */
export function encerrarConversaInativa(tenantId, { conversaId, janela }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        status = 'resolvida'
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
        AND status = 'aberta'
        AND aguardando_humano_desde IS NULL
        AND usuario_atribuido_id IS NULL
        AND janela_24h_expira_em = ${janela}::timestamp
    `;

    if (alteradas === 0) {
      return false;
    }

    await publicarEventos(tx, tenantId, [
      eventoConversaResolvida({ conversaId, origem: ORIGENS_DO_EVENTO.INATIVIDADE }),
    ]);

    return true;
  });
}
