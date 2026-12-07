/**
 * @file ADAPTER: rodadas do bot (`rodadas_bot`, migration 0077) e as leituras da conversa que o
 * orquestrador (S1-C01) precisa: a mensagem recebida, a conversa, o histórico e se o bot deve
 * ficar calado.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { TIPOS_EXTERNOS_DA_META } from '../constants.js';

/**
 * ADAPTER: tudo por `getTenantClient` (RLS) e com `tenant_id` explícito. A posse da rodada é
 * o número `tentativas`: toda gravação confere o número, então a execução que perdeu a posse
 * (prazo vencido e outra retomou) não grava nada.
 *
 * @typedef {{
 *   mensagem: { id: string, conversaId: string, direcao: string, tipo: string,
 *               texto: string | null },
 *   conversa: { id: string, canalId: string, status: string, modoIa: string,
 *               leadId: string | null, janelaExpiraEm: Date | null },
 *   ultimaSaidaManual: boolean,
 *   ultimaDecisao: string | null,
 *   haEntradaMaisNova: boolean,
 * }} SituacaoDaRodada
 */

/**
 * A mensagem recebida, a conversa e os sinais de "humano na conversa": a última saída da
 * empresa (manual ou da IA) foi de um humano? A última rodada decidida da conversa foi um
 * transbordo? Chegou mensagem do cliente com texto depois desta? (Figurinha, reação ou mídia
 * sem legenda não abrem rodada, então não podem calar a pergunta anterior.)
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @returns {Promise<SituacaoDaRodada | null>}
 */
export function lerSituacaoDaRodada(tenantId, mensagemId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          m.id::text AS "mensagemId",
          m.direcao,
          m.tipo,
          COALESCE(NULLIF(btrim(m.conteudo), ''), NULLIF(btrim(m.transcricao), '')) AS texto,
          v.id::text AS "conversaId",
          v.canal_id::text AS "canalId",
          v.status,
          v.modo_ia AS "modoIa",
          v.lead_id::text AS "leadId",
          v.janela_24h_expira_em AS "janelaExpiraEm",
          (
            SELECT
              s.tipo_envio = 'manual'
            FROM
              modulo_atendimento.mensagens s
            WHERE
              s.tenant_id = v.tenant_id
              AND s.conversa_id = v.id
              AND s.direcao = 'saida'
              AND s.tipo_envio IN ('manual', 'ia')
            ORDER BY
              s.created_at DESC,
              s.id DESC
            LIMIT
              1
          ) AS "ultimaSaidaManual",
          (
            SELECT
              r.decisao
            FROM
              modulo_atendimento.rodadas_bot r
            WHERE
              r.tenant_id = v.tenant_id
              AND r.conversa_id = v.id
              AND r.mensagem_id <> m.id
              AND r.decisao IS NOT NULL
            ORDER BY
              r.created_at DESC,
              r.id DESC
            LIMIT
              1
          ) AS "ultimaDecisao",
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.mensagens e
            WHERE
              e.tenant_id = v.tenant_id
              AND e.conversa_id = v.id
              AND e.direcao = 'entrada'
              AND (e.created_at, e.id) > (m.created_at, m.id)
              AND COALESCE(NULLIF(btrim(e.conteudo), ''), NULLIF(btrim(e.transcricao), '')) IS NOT NULL
          ) AS "haEntradaMaisNova"
        FROM
          modulo_atendimento.mensagens m
          JOIN modulo_atendimento.conversas v ON v.tenant_id = m.tenant_id
          AND v.id = m.conversa_id
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND m.id = ${mensagemId}::uuid
      `
    );

    const linha = linhas[0];

    if (!linha) {
      return null;
    }

    return {
      mensagem: {
        id: linha.mensagemId,
        conversaId: linha.conversaId,
        direcao: linha.direcao,
        tipo: linha.tipo,
        texto: linha.texto,
      },
      conversa: {
        id: linha.conversaId,
        canalId: linha.canalId,
        status: linha.status,
        modoIa: linha.modoIa,
        leadId: linha.leadId,
        janelaExpiraEm: linha.janelaExpiraEm,
      },
      ultimaSaidaManual: linha.ultimaSaidaManual === true,
      ultimaDecisao: linha.ultimaDecisao ?? null,
      haEntradaMaisNova: linha.haEntradaMaisNova === true,
    };
  });
}

/**
 * As últimas mensagens da conversa, da mais antiga para a mais nova. Texto: o conteúdo ou, no
 * áudio, a transcrição. Reação fica de fora e figurinha sai com o tipo `figurinha` (ENT-12).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, limite: number }} pedido
 * @returns {Promise<{ direcao: 'entrada' | 'saida', tipo: string, texto: string | null }[]>}
 */
export function lerHistorico(tenantId, { conversaId, limite }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          direcao,
          tipo,
          texto
        FROM
          (
            SELECT
              m.direcao,
              CASE
                WHEN m.tipo_externo = ${TIPOS_EXTERNOS_DA_META.FIGURINHA} THEN 'figurinha'
                ELSE m.tipo
              END AS tipo,
              COALESCE(NULLIF(btrim(m.conteudo), ''), NULLIF(btrim(m.transcricao), '')) AS texto,
              m.created_at,
              m.id
            FROM
              modulo_atendimento.mensagens m
            WHERE
              m.tenant_id = ${tenantId}::uuid
              AND m.conversa_id = ${conversaId}::uuid
              AND m.tipo_externo IS DISTINCT FROM ${TIPOS_EXTERNOS_DA_META.REACAO}
            ORDER BY
              m.created_at DESC,
              m.id DESC
            LIMIT
              ${limite}
          ) recentes
        ORDER BY
          created_at,
          id
      `
    );

    return linhas;
  });
}

/**
 * Abre a rodada da mensagem ou retoma uma `processando` cuja posse venceu (ou foi solta).
 * Rodada decidida, enviando, concluída ou com posse viva: `null` (não faz nada). Um comando
 * só, então duas execuções simultâneas nunca ficam as duas com a posse.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string, posseSegundos: number }} pedido
 * @returns {Promise<{ id: string, tentativas: number } | null>}
 */
export function tomarRodada(tenantId, { conversaId, mensagemId, posseSegundos }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string, tentativas: number }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.rodadas_bot (tenant_id, conversa_id, mensagem_id, tentativa_em)
        VALUES
          (${tenantId}::uuid, ${conversaId}::uuid, ${mensagemId}::uuid, CURRENT_TIMESTAMP)
        ON CONFLICT (tenant_id, mensagem_id) DO UPDATE
        SET
          tentativas = modulo_atendimento.rodadas_bot.tentativas + 1,
          tentativa_em = CURRENT_TIMESTAMP
        WHERE
          modulo_atendimento.rodadas_bot.estado = 'processando'
          AND (
            modulo_atendimento.rodadas_bot.tentativa_em IS NULL
            OR modulo_atendimento.rodadas_bot.tentativa_em < CURRENT_TIMESTAMP - make_interval(secs => ${posseSegundos})
          )
        RETURNING
          id::text,
          tentativas
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Solta a posse (falha transitória): a próxima tentativa do job retoma na hora.
 *
 * @param {string} tenantId
 * @param {{ rodadaId: string, tentativas: number }} posse
 * @returns {Promise<boolean>}
 */
export function liberarRodada(tenantId, { rodadaId, tentativas }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot
      SET
        tentativa_em = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${rodadaId}::uuid
        AND estado = 'processando'
        AND tentativas = ${tentativas}
    `;

    return alteradas > 0;
  });
}

/**
 * Grava a decisão e passa a rodada para `estado` (`concluida` ou `enviando`), só se a posse
 * ainda é desta execução. `enviando` é a posse do envio: só quem gravou chama o envio.
 *
 * @param {string} tenantId
 * @param {{
 *   rodadaId: string, tentativas: number, estado: string, modoIa: string | null,
 *   decisao: string, motivo: string, entrega: string, resposta: string | null,
 *   contextoVersao: string | null, modelo: string | null, custoCentavos: number | null,
 * }} decisao
 * @returns {Promise<boolean>}
 */
export function registrarDecisao(tenantId, decisao) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot
      SET
        estado = ${decisao.estado},
        modo_ia = ${decisao.modoIa},
        decisao = ${decisao.decisao},
        motivo = ${decisao.motivo},
        entrega = ${decisao.entrega},
        resposta = ${decisao.resposta},
        contexto_versao = ${decisao.contextoVersao},
        modelo = ${decisao.modelo},
        custo_centavos = ${decisao.custoCentavos}::numeric,
        tentativa_em = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${decisao.rodadaId}::uuid
        AND estado = 'processando'
        AND tentativas = ${decisao.tentativas}
    `;

    return alteradas > 0;
  });
}

/**
 * Rodada `enviando` → `concluida`, com a mensagem de saída que o envio gravou.
 *
 * @param {string} tenantId
 * @param {{ rodadaId: string, respostaMensagemId: string }} pedido
 * @returns {Promise<boolean>}
 */
export function concluirEnvioDaRodada(tenantId, { rodadaId, respostaMensagemId }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot
      SET
        estado = 'concluida',
        resposta_mensagem_id = ${respostaMensagemId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${rodadaId}::uuid
        AND estado = 'enviando'
    `;

    return alteradas > 0;
  });
}

/**
 * Rodada `enviando` → `falhou` (o envio recusou: janela fechada, canal fora...). O motivo é o
 * código do erro, nunca texto.
 *
 * @param {string} tenantId
 * @param {{ rodadaId: string, motivo: string }} pedido
 * @returns {Promise<boolean>}
 */
export function falharEnvioDaRodada(tenantId, { rodadaId, motivo }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot
      SET
        estado = 'falhou',
        motivo = ${motivo}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${rodadaId}::uuid
        AND estado = 'enviando'
    `;

    return alteradas > 0;
  });
}
