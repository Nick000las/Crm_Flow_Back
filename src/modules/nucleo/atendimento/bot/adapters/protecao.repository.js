/**
 * @file ADAPTER: persistência da proteção do bot. Pausas do anti-loop (`pausas_bot`, 0086,
 * S1-C11), os sinais de loop lidos da conversa e a marca do aviso do plano B (S1-C12) na
 * rodada (`rodadas_bot.resposta` e `resposta_mensagem_id`, 0077).
 */
import { getTenantClient } from '#core/db/tenantClient.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { ORIGENS_DO_EVENTO } from '#modules/nucleo/atendimento/eventos/constants.js';
import { eventoBotPausado } from '#modules/nucleo/atendimento/eventos/payloads.js';

/**
 * ADAPTER: tudo por `getTenantClient` (RLS) e com `tenant_id` explícito. Os prazos são em
 * segundos contra `CURRENT_TIMESTAMP` do banco (como a posse da rodada), sem hora do processo.
 *
 * @typedef {{
 *   respostasNaJanelaCurta: number, respostasNaJanelaLonga: number,
 *   ultimasRespostasDoBot: (string | null)[], entradasRecentes: (string | null)[],
 * }} SinaisLidos
 */

/**
 * A conversa tem pausa ativa do anti-loop?
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<boolean>}
 */
export function conversaTemPausaAtiva(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {unknown[]} */ (
      await tx.$queryRaw`
        SELECT
          1
        FROM
          modulo_atendimento.pausas_bot
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND retomada_em IS NULL
      `
    );

    return linhas.length > 0;
  });
}

/**
 * Grava a pausa; se a conversa já tem uma ativa, não faz nada. Pausa nova: `conversa.bot_pausado`
 * do C1 (S2-E01, origem `anti_loop`) na mesma transação.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string | null, motivo: string }} pausa
 * @returns {Promise<boolean>}  se gravou uma nova
 */
export function inserirPausa(tenantId, { conversaId, mensagemId, motivo }) {
  return getTenantClient(tenantId, async (tx) => {
    const [pausa] = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.pausas_bot (tenant_id, conversa_id, mensagem_id, motivo)
        VALUES
          (${tenantId}::uuid, ${conversaId}::uuid, ${mensagemId}::uuid, ${motivo})
        ON CONFLICT (tenant_id, conversa_id)
        WHERE
          retomada_em IS NULL DO NOTHING
        RETURNING
          id::text
      `
    );

    if (!pausa) {
      return false;
    }

    await publicarEventos(tx, tenantId, [
      eventoBotPausado({
        conversaId,
        origem: ORIGENS_DO_EVENTO.ANTI_LOOP,
        motivo,
        pausaId: pausa.id,
      }),
    ]);

    return true;
  });
}

/**
 * Encerra a pausa ativa da conversa (o Bloco D devolve ao bot, S1-D07).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, usuarioId: string | null }} pedido
 * @returns {Promise<boolean>}  se havia pausa ativa
 */
export function encerrarPausa(tenantId, { conversaId, usuarioId }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.pausas_bot
      SET
        retomada_em = CURRENT_TIMESTAMP,
        retomada_por = ${usuarioId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND conversa_id = ${conversaId}::uuid
        AND retomada_em IS NULL
    `;

    return alteradas > 0;
  });
}

/**
 * O que o anti-loop compara: quantas respostas o bot entregou em cada janela, o texto das
 * últimas respostas do bot e o das mensagens recebidas na janela longa (com a atual). Os
 * textos só voltam a quem chamou; nunca vão a log.
 *
 * Respostas entregues (R-24): as mensagens de saída do bot (`tipo_envio = 'ia'`) que não
 * falharam, qualquer que seja o caminho (rodada em `autopilot`, rascunho aprovado por uma
 * pessoa, envio pelo prazo de aprovação). Cada mensagem conta uma vez; a saída manual de um
 * atendente, a automação (boas-vindas, plano B, inatividade) e o template não contam. A que
 * ainda está na fila conta (vai sair).
 *
 * @param {string} tenantId
 * @param {{
 *   conversaId: string, janelaCurtaSegundos: number, janelaLongaSegundos: number,
 *   respostasComparadas: number, entradasComparadas: number,
 * }} pedido
 * @returns {Promise<SinaisLidos>}
 */
export function lerSinaisDeLoop(tenantId, pedido) {
  const { conversaId, janelaCurtaSegundos, janelaLongaSegundos } = pedido;

  return getTenantClient(tenantId, async (tx) => {
    const [contagem] = /** @type {{ curta: number, longa: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          count(*) FILTER (
            WHERE
              created_at >= CURRENT_TIMESTAMP - make_interval(secs => ${janelaCurtaSegundos})
          )::int AS curta,
          count(*)::int AS longa
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND direcao = 'saida'
          AND tipo_envio = 'ia'
          AND status_entrega <> 'falhou'
          AND envio_estado IS DISTINCT FROM 'falhou'
          AND created_at >= CURRENT_TIMESTAMP - make_interval(secs => ${janelaLongaSegundos})
      `
    );

    const respostas = /** @type {{ texto: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          conteudo AS texto
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND direcao = 'saida'
          AND tipo_envio = 'ia'
        ORDER BY
          created_at DESC,
          id DESC
        LIMIT
          ${pedido.respostasComparadas}
      `
    );

    const entradas = /** @type {{ texto: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          COALESCE(NULLIF(btrim(conteudo), ''), NULLIF(btrim(transcricao), '')) AS texto
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND direcao = 'entrada'
          AND created_at >= CURRENT_TIMESTAMP - make_interval(secs => ${janelaLongaSegundos})
        ORDER BY
          created_at DESC,
          id DESC
        LIMIT
          ${pedido.entradasComparadas}
      `
    );

    return {
      respostasNaJanelaCurta: contagem?.curta ?? 0,
      respostasNaJanelaLonga: contagem?.longa ?? 0,
      ultimasRespostasDoBot: respostas.map((linha) => linha.texto),
      entradasRecentes: entradas.map((linha) => linha.texto),
    };
  });
}

/**
 * Reserva o aviso do plano B na rodada: grava o texto padrão em `resposta` se nenhuma outra
 * rodada da conversa já avisou (motivo `sem_ia` ou `ia_falhou`, com `resposta`) dentro do
 * período. O lock por conversa evita duas rodadas simultâneas reservarem juntas.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, rodadaId: string, texto: string, periodoSegundos: number }} pedido
 * @returns {Promise<boolean>}  se esta rodada ficou com o aviso
 */
export function reservarAvisoSemIA(tenantId, { conversaId, rodadaId, texto, periodoSegundos }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`plano_b:${tenantId}:${conversaId}`}, 0))
    `;

    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot r
      SET
        resposta = ${texto}
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.id = ${rodadaId}::uuid
        AND r.conversa_id = ${conversaId}::uuid
        AND r.resposta IS NULL
        AND NOT EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.rodadas_bot o
          WHERE
            o.tenant_id = r.tenant_id
            AND o.conversa_id = r.conversa_id
            AND o.id <> r.id
            AND o.motivo IN ('sem_ia', 'ia_falhou')
            AND o.resposta IS NOT NULL
            AND o.created_at >= CURRENT_TIMESTAMP - make_interval(secs => ${periodoSegundos})
        )
    `;

    return alteradas > 0;
  });
}

/**
 * Liga a rodada à mensagem do aviso que o envio gravou.
 *
 * @param {string} tenantId
 * @param {{ rodadaId: string, mensagemId: string }} pedido
 * @returns {Promise<boolean>}
 */
export function confirmarAvisoSemIA(tenantId, { rodadaId, mensagemId }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot
      SET
        resposta_mensagem_id = ${mensagemId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${rodadaId}::uuid
    `;

    return alteradas > 0;
  });
}

/**
 * O envio recusou o aviso: solta a reserva (outra rodada pode avisar).
 *
 * @param {string} tenantId
 * @param {{ rodadaId: string }} pedido
 * @returns {Promise<boolean>}
 */
export function desfazerAvisoSemIA(tenantId, { rodadaId }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot
      SET
        resposta = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${rodadaId}::uuid
        AND resposta_mensagem_id IS NULL
    `;

    return alteradas > 0;
  });
}
