/**
 * @file ADAPTER: leituras de imagem (`modulo_atendimento.leituras_de_imagem`, migration 0167) e a
 * chave por tenant `config_bot.entender_imagens` (0168). Tudo pelo tenant (RLS).
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { ERROS_DA_MENSAGEM } from '#modules/nucleo/atendimento/constants.js';

import { ESTADOS_DA_LEITURA } from '../constants.js';

/**
 * @typedef {{
 *   tipo: string, direcao: string, conversaId: string, arquivoId: string | null,
 *   erroCodigo: string | null, jaResolvida: boolean, ligado: boolean,
 * }} MensagemParaLer
 */

/**
 * @param {string} tenantId
 * @param {string} mensagemId
 * @returns {Promise<MensagemParaLer | null>}
 */
export function buscarMensagemParaLer(tenantId, mensagemId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        m.tipo,
        m.direcao,
        m.conversa_id::text AS "conversaId",
        m.arquivo_id::text AS "arquivoId",
        m.erro_codigo AS "erroCodigo",
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.leituras_de_imagem l
          WHERE
            l.tenant_id = m.tenant_id
            AND l.mensagem_id = m.id
        ) AS "jaResolvida",
        COALESCE(
          (
            SELECT
              cb.entender_imagens
            FROM
              modulo_atendimento.config_bot cb
            WHERE
              cb.tenant_id = m.tenant_id
          ),
          FALSE
        ) AS ligado
      FROM
        modulo_atendimento.mensagens m
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND m.id = ${mensagemId}::uuid
    `;

    return /** @type {MensagemParaLer[]} */ (linhas)[0] ?? null;
  });
}

/**
 * Leituras feitas (que custaram): na conversa, na última hora, e no tenant, nas últimas 24 horas.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<{ naConversaNaHora: number, noTenantNoDia: number }>}
 */
export function contarLeituras(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        count(*) FILTER (
          WHERE
            conversa_id = ${conversaId}::uuid
            AND created_at >= CURRENT_TIMESTAMP - INTERVAL '1 hour'
        )::int AS "naConversaNaHora",
        count(*)::int AS "noTenantNoDia"
      FROM
        modulo_atendimento.leituras_de_imagem
      WHERE
        tenant_id = ${tenantId}::uuid
        AND estado = ${ESTADOS_DA_LEITURA.LIDA}
        AND created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
    `;

    return /** @type {{ naConversaNaHora: number, noTenantNoDia: number }[]} */ (linhas)[0];
  });
}

/**
 * Grava a leitura se a imagem ainda está disponível: a anonimização do titular (C4) limpa a mídia
 * e marca `midia_indisponivel`, e a descrição não pode voltar depois disso.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string, tipo: string, resumo: string | null,
 *   textoLido: string | null, valorCentavos: number | null, data: string | null,
 *   visivel: string | null, textoDoBot: string, nota: string, modelo: string,
 *   tokensEntrada: number, tokensSaida: number }} leitura
 * @returns {Promise<boolean>} se gravou
 */
export function gravarLeitura(tenantId, leitura) {
  return getTenantClient(tenantId, async (tx) => {
    const gravadas = await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.leituras_de_imagem (
          tenant_id,
          conversa_id,
          mensagem_id,
          estado,
          tipo,
          resumo,
          texto_lido,
          valor_centavos,
          data_do_comprovante,
          visivel,
          texto_do_bot,
          nota,
          modelo,
          tokens_entrada,
          tokens_saida
        )
      SELECT
        ${tenantId}::uuid,
        ${leitura.conversaId}::uuid,
        ${leitura.mensagemId}::uuid,
        ${ESTADOS_DA_LEITURA.LIDA},
        ${leitura.tipo},
        ${leitura.resumo},
        ${leitura.textoLido},
        ${leitura.valorCentavos}::bigint,
        ${leitura.data},
        ${leitura.visivel},
        ${leitura.textoDoBot},
        ${leitura.nota},
        ${leitura.modelo},
        ${leitura.tokensEntrada}::int,
        ${leitura.tokensSaida}::int
      WHERE
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.mensagens m
          WHERE
            m.tenant_id = ${tenantId}::uuid
            AND m.id = ${leitura.mensagemId}::uuid
            AND m.arquivo_id IS NOT NULL
            AND m.erro_codigo IS DISTINCT FROM ${ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL}
        )
      ON CONFLICT (tenant_id, mensagem_id) DO NOTHING
    `;

    return gravadas > 0;
  });
}

/**
 * Marca que esta imagem não será lida (e por quê): a rodada do bot para de esperar por ela.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string, motivo: string }} dados
 */
export function gravarNaoLida(tenantId, { conversaId, mensagemId, motivo }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.leituras_de_imagem (tenant_id, conversa_id, mensagem_id, estado, motivo)
      VALUES
        (${tenantId}::uuid, ${conversaId}::uuid, ${mensagemId}::uuid, ${ESTADOS_DA_LEITURA.NAO_LIDA}, ${motivo})
      ON CONFLICT (tenant_id, mensagem_id) DO NOTHING
    `,
  );
}

/**
 * @param {string} tenantId
 * @returns {Promise<boolean>}
 */
export function lerChaveDeImagens(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        entender_imagens AS ligado
      FROM
        modulo_atendimento.config_bot
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    return /** @type {{ ligado: boolean }[]} */ (linhas)[0]?.ligado ?? false;
  });
}

/**
 * Cria a linha de `config_bot` se faltar, com `ligado = FALSE` (não liga o bot).
 *
 * @param {string} tenantId
 * @param {{ ligado: boolean, usuarioId: string }} dados
 */
export function gravarChaveDeImagens(tenantId, { ligado, usuarioId }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.config_bot (tenant_id, entender_imagens, atualizado_em, atualizado_por)
        VALUES
          (${tenantId}::uuid, ${ligado}, CURRENT_TIMESTAMP, ${usuarioId}::uuid)
        ON CONFLICT (tenant_id) DO UPDATE
        SET
          entender_imagens = EXCLUDED.entender_imagens,
          atualizado_em = EXCLUDED.atualizado_em,
          atualizado_por = EXCLUDED.atualizado_por
      `,
  );
}
