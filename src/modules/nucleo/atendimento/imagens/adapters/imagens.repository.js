/**
 * @file ADAPTER: leituras de imagem (`modulo_atendimento.leituras_de_imagem`, migration 0167) e a
 * chave por tenant `config_bot.entender_imagens` (0168). As leituras de documento (S3-F04, 0217) usam
 * a mesma tabela, com `origem = 'documento'` e a chave delas. Tudo pelo tenant (RLS).
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { ERROS_DA_MENSAGEM } from '#modules/nucleo/atendimento/constants.js';

import { ESTADOS_DA_LEITURA, ORIGENS_DA_LEITURA } from '../constants.js';

/**
 * @typedef {{
 *   tipo: string, direcao: string, conversaId: string, arquivoId: string | null,
 *   erroCodigo: string | null, jaResolvida: boolean, ligado: boolean,
 * }} MensagemParaLer
 */

/**
 * `ligado` é a chave da `origem`: a das imagens ou a dos documentos.
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {string} [origem]
 * @returns {Promise<MensagemParaLer | null>}
 */
export function buscarMensagemParaLer(tenantId, mensagemId, origem = ORIGENS_DA_LEITURA.IMAGEM) {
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
              CASE
                WHEN ${origem} = ${ORIGENS_DA_LEITURA.DOCUMENTO} THEN cb.entender_documentos
                ELSE cb.entender_imagens
              END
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
 * Leituras feitas de uma origem: na conversa, na última hora, e no tenant, nas últimas 24 horas. Foto
 * e documento têm limites separados.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {string} [origem]
 * @returns {Promise<{ naConversaNaHora: number, noTenantNoDia: number }>}
 */
export function contarLeituras(tenantId, conversaId, origem = ORIGENS_DA_LEITURA.IMAGEM) {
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
        AND origem = ${origem}
        AND created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
    `;

    return /** @type {{ naConversaNaHora: number, noTenantNoDia: number }[]} */ (linhas)[0];
  });
}

/**
 * Grava a leitura se a mídia ainda está disponível: a anonimização do titular (C4) limpa a mídia
 * e marca `midia_indisponivel`, e a descrição não pode voltar depois disso.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string, tipo: string, textoDoBot: string, nota: string,
 *   origem?: string, resumo?: string | null, textoLido?: string | null,
 *   valorCentavos?: number | null, data?: string | null, visivel?: string | null,
 *   modelo?: string | null, tokensEntrada?: number, tokensSaida?: number }} leitura  o documento não
 *   tem modelo nem tokens (não passa por IA)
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
          origem,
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
        ${leitura.origem ?? ORIGENS_DA_LEITURA.IMAGEM},
        ${ESTADOS_DA_LEITURA.LIDA},
        ${leitura.tipo},
        ${leitura.resumo ?? null},
        ${leitura.textoLido ?? null},
        ${leitura.valorCentavos ?? null}::bigint,
        ${leitura.data ?? null},
        ${leitura.visivel ?? null},
        ${leitura.textoDoBot},
        ${leitura.nota},
        ${leitura.modelo ?? null},
        ${leitura.tokensEntrada ?? 0}::int,
        ${leitura.tokensSaida ?? 0}::int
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
 * Marca que esta mídia não será lida (e por quê): a rodada do bot para de esperar por ela.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string, motivo: string, origem?: string }} dados
 */
export function gravarNaoLida(
  tenantId,
  { conversaId, mensagemId, motivo, origem = ORIGENS_DA_LEITURA.IMAGEM },
) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.leituras_de_imagem (tenant_id, conversa_id, mensagem_id, origem, estado, motivo)
      VALUES
        (${tenantId}::uuid, ${conversaId}::uuid, ${mensagemId}::uuid, ${origem}, ${ESTADOS_DA_LEITURA.NAO_LIDA}, ${motivo})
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
