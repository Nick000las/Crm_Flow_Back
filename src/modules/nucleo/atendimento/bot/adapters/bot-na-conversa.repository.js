/**
 * @file ADAPTER: o bot na conversa (S1-D07, migration 0083): ler os sinais (pausa, transbordo,
 * humano na conversa, anti-loop), devolver a conversa ao bot, pausar com prazo e encerrar a
 * pausa vencida (na leitura e na varredura do worker). Cada mudança publica o seu evento do C1
 * (S2-E01) na mesma transação.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { ORIGENS_DO_EVENTO } from '#modules/nucleo/atendimento/eventos/constants.js';
import {
  eventoBotDevolvido,
  eventoBotPausado,
} from '#modules/nucleo/atendimento/eventos/payloads.js';

import {
  MODO_IA_EM_VIGOR,
  SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO,
  TRANSBORDO_PENDENTE,
} from './humano-na-conversa.sql.js';

/**
 * @typedef {{
 *   responsavelId: string | null, canalId: string, status: string, modoIa: string, pausadoAte: Date | null,
 *   pausadoPorId: string | null, pausadoPorNome: string | null, devolvidoEm: Date | null,
 *   devolvidoPorId: string | null, devolvidoPorNome: string | null, aguardandoHumano: boolean,
 *   pausadoPorLoop: boolean, saidaHumana: boolean, transbordoPendente: boolean,
 *   transbordoGatilho: string | null, contatoBloqueado: boolean,
 * }} LinhaDoBotNaConversa
 */

/**
 * Os sinais do bot na conversa, ou `null` se ela não existe no tenant. `modoIa` é o em vigor e
 * `pausadoAte` só vem com a pausa ainda valendo.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<LinhaDoBotNaConversa | null>}
 */
export function lerBotDaConversa(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          v.usuario_atribuido_id::text AS "responsavelId",
          v.canal_id::text AS "canalId",
          v.status,
          ${MODO_IA_EM_VIGOR} AS "modoIa",
          CASE
            WHEN v.bot_pausado_ate > CURRENT_TIMESTAMP THEN v.bot_pausado_ate
          END AS "pausadoAte",
          v.bot_pausado_por::text AS "pausadoPorId",
          up.nome AS "pausadoPorNome",
          v.bot_devolvido_em AS "devolvidoEm",
          v.bot_devolvido_por::text AS "devolvidoPorId",
          ud.nome AS "devolvidoPorNome",
          v.aguardando_humano_desde IS NOT NULL AS "aguardandoHumano",
          CASE
            WHEN v.aguardando_humano_desde IS NOT NULL THEN v.transbordo_gatilho
          END AS "transbordoGatilho",
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.pausas_bot p
            WHERE
              p.tenant_id = v.tenant_id
              AND p.conversa_id = v.id
              AND p.retomada_em IS NULL
          ) AS "pausadoPorLoop",
          ${SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO} AS "saidaHumana",
          ${TRANSBORDO_PENDENTE} AS "transbordoPendente",
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.contatos_canal ct
            WHERE
              ct.tenant_id = v.tenant_id
              AND ct.id = v.contato_id
              AND ct.bloqueado_em IS NOT NULL
          ) AS "contatoBloqueado"
        FROM
          modulo_atendimento.conversas v
          LEFT JOIN public.usuarios up ON up.tenant_id = v.tenant_id
          AND up.id = v.bot_pausado_por
          LEFT JOIN public.usuarios ud ON ud.tenant_id = v.tenant_id
          AND ud.id = v.bot_devolvido_por
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id = ${conversaId}::uuid
      `
    );

    const linha = linhas[0];

    if (!linha) {
      return null;
    }

    return {
      ...linha,
      aguardandoHumano: linha.aguardandoHumano === true,
      pausadoPorLoop: linha.pausadoPorLoop === true,
      saidaHumana: linha.saidaHumana === true,
      transbordoPendente: linha.transbordoPendente === true,
      contatoBloqueado: linha.contatoBloqueado === true,
    };
  });
}

/**
 * Pausa vencida: a conversa volta ao modo de antes e a marca da pausa sai. `true` se havia
 * uma vencida.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<boolean>}
 */
export function encerrarPausaVencida(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        modo_ia = modo_ia_antes_da_pausa,
        modo_ia_antes_da_pausa = NULL,
        bot_pausado_ate = NULL,
        bot_pausado_por = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
        AND bot_pausado_ate IS NOT NULL
        AND bot_pausado_ate <= CURRENT_TIMESTAMP
    `;

    if (alteradas === 0) {
      return false;
    }

    await publicarEventos(tx, tenantId, [
      eventoBotDevolvido({ conversaId, origem: ORIGENS_DO_EVENTO.FIM_DA_PAUSA }),
    ]);

    return true;
  });
}

/**
 * Varredura do worker: encerra as pausas vencidas do tenant (volta o modo de antes), no máximo
 * `limite` por vez, as mais antigas primeiro. Devolve as conversas que mudaram.
 *
 * @param {string} tenantId
 * @param {number} limite
 * @returns {Promise<string[]>}
 */
export function encerrarPausasVencidas(tenantId, limite) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.conversas
        SET
          modo_ia = modo_ia_antes_da_pausa,
          modo_ia_antes_da_pausa = NULL,
          bot_pausado_ate = NULL,
          bot_pausado_por = NULL
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id IN (
            SELECT
              id
            FROM
              modulo_atendimento.conversas
            WHERE
              tenant_id = ${tenantId}::uuid
              AND bot_pausado_ate IS NOT NULL
              AND bot_pausado_ate <= CURRENT_TIMESTAMP
            ORDER BY
              bot_pausado_ate,
              id
            LIMIT
              ${limite}::int
            FOR UPDATE
              SKIP LOCKED
          )
          AND bot_pausado_ate IS NOT NULL
          AND bot_pausado_ate <= CURRENT_TIMESTAMP
        RETURNING
          id::text
      `
    );

    const conversaIds = linhas.map((linha) => linha.id);

    await publicarEventos(
      tx,
      tenantId,
      conversaIds.map((conversaId) =>
        eventoBotDevolvido({ conversaId, origem: ORIGENS_DO_EVENTO.FIM_DA_PAUSA }),
      ),
    );

    return conversaIds;
  });
}

/**
 * Devolve a conversa ao bot (TRA-06): marca o corte (`bot_devolvido_em`, quem devolveu), deixa
 * de aguardar humano e encerra a pausa com prazo (volta o modo de antes). O último transbordo
 * (gatilho, motivo, termo) fica como estava. Conversa resolvida ou inexistente: `false`.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, usuarioId: string }} pedido
 * @returns {Promise<boolean>}
 */
export function devolverConversaAoBot(tenantId, { conversaId, usuarioId }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        bot_devolvido_em = CURRENT_TIMESTAMP,
        bot_devolvido_por = ${usuarioId}::uuid,
        aguardando_humano_desde = NULL,
        modo_ia = COALESCE(modo_ia_antes_da_pausa, modo_ia),
        modo_ia_antes_da_pausa = NULL,
        bot_pausado_ate = NULL,
        bot_pausado_por = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
        AND status <> 'resolvida'
    `;

    if (alteradas === 0) {
      return false;
    }

    await publicarEventos(tx, tenantId, [
      eventoBotDevolvido({ conversaId, origem: ORIGENS_DO_EVENTO.PESSOA, usuarioId }),
    ]);

    return true;
  });
}

/**
 * Pausa o bot na conversa (TRA-13): modo `desativado` com prazo, guardando o modo de antes. Já
 * pausada: troca o prazo e mantém o modo de antes. Conversa resolvida, inexistente ou em
 * `desativado` sem prazo: `false`.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, usuarioId: string, minutos: number }} pedido
 * @returns {Promise<boolean>}
 */
export function pausarBotNaConversa(tenantId, { conversaId, usuarioId, minutos }) {
  return getTenantClient(tenantId, async (tx) => {
    const [pausada] = /** @type {{ pausadoAte: Date }[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.conversas
        SET
          modo_ia_antes_da_pausa = COALESCE(modo_ia_antes_da_pausa, modo_ia),
          modo_ia = 'desativado',
          bot_pausado_ate = CURRENT_TIMESTAMP + make_interval(mins => ${minutos}::int),
          bot_pausado_por = ${usuarioId}::uuid
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${conversaId}::uuid
          AND status <> 'resolvida'
          AND (
            modo_ia <> 'desativado'
            OR bot_pausado_ate IS NOT NULL
          )
        RETURNING
          bot_pausado_ate AT TIME ZONE current_setting('TimeZone') AS "pausadoAte"
      `
    );

    if (!pausada) {
      return false;
    }

    await publicarEventos(tx, tenantId, [
      eventoBotPausado({
        conversaId,
        origem: ORIGENS_DO_EVENTO.PESSOA,
        usuarioId,
        pausadoAte: pausada.pausadoAte,
      }),
    ]);

    return true;
  });
}
