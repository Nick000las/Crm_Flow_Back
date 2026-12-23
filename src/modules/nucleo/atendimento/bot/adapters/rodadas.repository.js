/**
 * @file ADAPTER: rodadas do bot (`rodadas_bot`, migration 0077) e as leituras da conversa que o
 * orquestrador (S1-C01) precisa: a mensagem recebida, a conversa, o histórico e se o bot deve
 * ficar calado.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { ORIGENS_DA_LEITURA } from '#modules/nucleo/atendimento/imagens/constants.js';

import { ESPERA_DA_TRANSCRICAO, MOTIVOS_DA_RODADA, TIPOS_EXTERNOS_DA_META } from '../constants.js';
import {
  MODO_IA_EM_VIGOR,
  SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO,
  TRANSBORDO_PENDENTE,
} from './humano-na-conversa.sql.js';

/**
 * O texto da mensagem para o bot (alias `m`): a legenda, ou a transcrição do áudio, ou, na imagem
 * ou no PDF (S3-F04) que o bot entendeu (S2-D05), a leitura (já mascarada, entre marcas de dado) depois
 * da legenda. Mídia sem leitura (recurso desligado, limite, falha) fica como sempre: só a legenda.
 */
const leituraDaMensagem = (filtro = Prisma.empty) => Prisma.sql`(
  SELECT
    l.texto_do_bot
  FROM
    modulo_atendimento.leituras_de_imagem l
  WHERE
    l.tenant_id = m.tenant_id
    AND l.mensagem_id = m.id
    AND l.estado = 'lida' ${filtro}
)`;
const LEITURA_DA_IMAGEM = leituraDaMensagem();
/** @param {Prisma.Sql} leitura */
const textoCom = (leitura) => Prisma.sql`COALESCE(
  NULLIF(btrim(concat_ws(chr(10), NULLIF(btrim(m.conteudo), ''), ${leitura})), ''),
  NULLIF(btrim(m.transcricao), '')
)`;
const TEXTO_DA_MENSAGEM = textoCom(LEITURA_DA_IMAGEM);
/**
 * O mesmo sem o texto do PDF: é por aqui que passam as regras que reagem a palavras (transbordo,
 * irritação, assunto bloqueado, busca na base, lacuna). Um contrato que cita "processo" ou
 * "cancelamento" não é o cliente pedindo isso. Quem separa é a origem gravada da leitura, nunca as
 * marcas do texto: o cliente pode digitar uma marca igual e tudo que ele escreveu continua valendo.
 */
const TEXTO_DO_CLIENTE = textoCom(
  leituraDaMensagem(Prisma.sql`AND l.origem <> ${ORIGENS_DA_LEITURA.DOCUMENTO}`),
);
/** A mensagem tem leitura (de imagem ou de documento) entrando no prompt (a fonte `imagem` da auditoria). */
const TEM_LEITURA_DE_IMAGEM = Prisma.sql`(${LEITURA_DA_IMAGEM} IS NOT NULL)`;

/**
 * ADAPTER: tudo por `getTenantClient` (RLS) e com `tenant_id` explícito. A posse da rodada é
 * o número `tentativas`: toda gravação confere o número, então a execução que perdeu a posse
 * (prazo vencido e outra retomou) não grava nada.
 *
 * @typedef {{
 *   mensagem: { id: string, conversaId: string, direcao: string, tipo: string,
 *               texto: string | null, textoDoCliente?: string | null },
 *   conversa: { id: string, canalId: string, status: string, modoIa: string,
 *               leadId: string | null, janelaExpiraEm: Date | null },
 *   ultimaSaidaManual: boolean,
 *   ultimaDecisao: string | null,
 *   transbordoPendente?: boolean,
 *   contatoBloqueado?: boolean,
 *   haEntradaMaisNova: boolean,
 *   audioSemTranscricao?: boolean,
 *   rajadaJaRespondida?: boolean,
 * }} SituacaoDaRodada
 */

/**
 * A mensagem recebida, a conversa e os sinais de "humano na conversa" (S1-D07, TRA-07): uma
 * pessoa respondeu depois da última devolução ao bot (`ultimaSaidaManual`)? A conversa aguarda
 * humano, ou a última rodada depois da devolução transbordou (`transbordoPendente`)? A última
 * rodada decidida (`ultimaDecisao`, para o aviso de assistente virtual). Chegou mensagem do
 * cliente com texto depois desta? (Figurinha, reação ou mídia sem legenda não abrem rodada,
 * então não podem calar a pergunta anterior.) O modo é o em vigor: pausa com prazo vencido
 * (0083) já vale como o modo de antes.
 *
 * Rajada de texto e áudio (R-27): `audioSemTranscricao` diz se a conversa tem outro áudio
 * recebido há menos de `ESPERA_DA_TRANSCRICAO.TETO_SEGUNDOS`, sem transcrição e sem falha
 * marcada (a rodada espera por ele). `rajadaJaRespondida` diz se outra rodada da conversa foi
 * aberta depois que esta mensagem chegou: ela leu o histórico com esta mensagem e é a resposta
 * da rajada.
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
          ${TEXTO_DA_MENSAGEM} AS texto,
          ${TEXTO_DO_CLIENTE} AS "textoDoCliente",
          v.id::text AS "conversaId",
          v.canal_id::text AS "canalId",
          v.status,
          ${MODO_IA_EM_VIGOR} AS "modoIa",
          v.lead_id::text AS "leadId",
          v.janela_24h_expira_em AS "janelaExpiraEm",
          ${SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO} AS "ultimaSaidaManual",
          ${TRANSBORDO_PENDENTE} AS "transbordoPendente",
          -- S2-G08: o contato bloqueado não recebe o bot nem automação.
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.contatos_canal ct
            WHERE
              ct.tenant_id = v.tenant_id
              AND ct.id = v.contato_id
              AND ct.bloqueado_em IS NOT NULL
          ) AS "contatoBloqueado",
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
              -- Modo observação (S2-A08): nada saiu, o bot não falou.
              AND r.entrega IS DISTINCT FROM 'observacao'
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
              AND (e.created_at, e.seq) > (m.created_at, m.seq)
              AND COALESCE(NULLIF(btrim(e.conteudo), ''), NULLIF(btrim(e.transcricao), '')) IS NOT NULL
          ) AS "haEntradaMaisNova",
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.mensagens a
            WHERE
              a.tenant_id = v.tenant_id
              AND a.conversa_id = v.id
              AND a.direcao = 'entrada'
              AND a.erro_codigo IS NULL
              AND (
                (
                  a.id <> m.id
                  AND a.tipo = 'audio'
                  AND NULLIF(btrim(a.transcricao), '') IS NULL
                )
                -- Imagem à espera da leitura (S2-D05): só com a chave do tenant ligada e
                -- enquanto não houver leitura nem a marca de "não lida" (que a libera).
                OR (
                  a.tipo = 'imagem'
                  AND COALESCE(
                    (
                      SELECT
                        cb.entender_imagens
                      FROM
                        modulo_atendimento.config_bot cb
                      WHERE
                        cb.tenant_id = a.tenant_id
                    ),
                    FALSE
                  )
                  AND NOT EXISTS (
                    SELECT
                      1
                    FROM
                      modulo_atendimento.leituras_de_imagem li
                    WHERE
                      li.tenant_id = a.tenant_id
                      AND li.mensagem_id = a.id
                  )
                )
                -- PDF à espera da leitura (S3-F04): a mesma regra, com a chave dos documentos.
                OR (
                  a.tipo = 'documento'
                  AND EXISTS (
                    SELECT
                      1
                    FROM
                      modulo_atendimento.config_bot cb
                    WHERE
                      cb.tenant_id = a.tenant_id
                      AND cb.entender_documentos
                  )
                  AND NOT EXISTS (
                    SELECT
                      1
                    FROM
                      modulo_atendimento.leituras_de_imagem li
                    WHERE
                      li.tenant_id = a.tenant_id
                      AND li.mensagem_id = a.id
                  )
                )
              )
              AND a.created_at >= CURRENT_TIMESTAMP - make_interval(secs => ${ESPERA_DA_TRANSCRICAO.TETO_SEGUNDOS})
          ) AS "audioSemTranscricao",
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.rodadas_bot o
            WHERE
              o.tenant_id = v.tenant_id
              AND o.conversa_id = v.id
              AND o.mensagem_id <> m.id
              AND o.created_at > m.created_at
          ) AS "rajadaJaRespondida"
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
        textoDoCliente: linha.textoDoCliente,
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
      transbordoPendente: linha.transbordoPendente === true,
      // S2-G08: lido na consulta, mas não chegava à rodada (o envio é que barrava).
      contatoBloqueado: linha.contatoBloqueado === true,
      haEntradaMaisNova: linha.haEntradaMaisNova === true,
      audioSemTranscricao: linha.audioSemTranscricao === true,
      rajadaJaRespondida: linha.rajadaJaRespondida === true,
    };
  });
}

/**
 * As últimas mensagens da conversa, da mais antiga para a mais nova. Texto: o conteúdo ou, no
 * áudio, a transcrição. Reação fica de fora e figurinha sai com o tipo `figurinha` (ENT-12).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, limite: number }} pedido
 * @returns {Promise<{ id: string, direcao: 'entrada' | 'saida', tipo: string,
 *   texto: string | null, leituraDeImagem: boolean }[]>}
 */
export function lerHistorico(tenantId, { conversaId, limite }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text,
          direcao,
          tipo,
          texto,
          "leituraDeImagem"
        FROM
          (
            SELECT
              m.direcao,
              CASE
                WHEN m.tipo_externo = ${TIPOS_EXTERNOS_DA_META.FIGURINHA} THEN 'figurinha'
                ELSE m.tipo
              END AS tipo,
              ${TEXTO_DA_MENSAGEM} AS texto,
              ${TEM_LEITURA_DE_IMAGEM} AS "leituraDeImagem",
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
 * Uma resposta por rajada (R-27): a rodada nova só abre se nenhuma outra da conversa foi aberta
 * depois que esta mensagem chegou (essa já leu o histórico com ela). A trava da conversa
 * (`pg_advisory_xact_lock` de `rodada:<tenant>:<conversa>`) faz a conferência e a gravação
 * valerem juntas: o texto que cansou de esperar e o áudio que acabou de ser transcrito nunca
 * abrem as duas. A retomada da própria rodada não é barrada.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string, posseSegundos: number }} pedido
 * @returns {Promise<{ id: string, tentativas: number } | null>}
 */
export function tomarRodada(tenantId, { conversaId, mensagemId, posseSegundos }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`rodada:${tenantId}:${conversaId}`}, 0))
    `;

    const linhas = /** @type {{ id: string, tentativas: number }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.rodadas_bot (tenant_id, conversa_id, mensagem_id, tentativa_em)
        SELECT
          ${tenantId}::uuid,
          ${conversaId}::uuid,
          ${mensagemId}::uuid,
          CURRENT_TIMESTAMP
        WHERE
          EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.rodadas_bot p
            WHERE
              p.tenant_id = ${tenantId}::uuid
              AND p.mensagem_id = ${mensagemId}::uuid
          )
          OR NOT EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.rodadas_bot o
              JOIN modulo_atendimento.mensagens m ON m.tenant_id = o.tenant_id
              AND m.id = ${mensagemId}::uuid
            WHERE
              o.tenant_id = ${tenantId}::uuid
              AND o.conversa_id = ${conversaId}::uuid
              AND o.mensagem_id <> ${mensagemId}::uuid
              AND o.created_at > m.created_at
          )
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
 * A conversa da rodada `rb` continua com o bot no modo `modoIa` lido no começo da rodada: não
 * resolvida, o mesmo modo em vigor, sem humano na conversa, sem transbordo pendente e sem pausa
 * do anti-loop (a não ser a que esta mesma mensagem abriu, que vira o transbordo da rodada).
 * São os sinais de `lerSituacaoDaRodada` e do anti-loop, conferidos de novo depois da IA.
 *
 * @param {string | null} modoIa
 */
const conversaSegueComOBot = (modoIa) => Prisma.sql`
  EXISTS (
    SELECT
      1
    FROM
      modulo_atendimento.conversas v
    WHERE
      v.tenant_id = rb.tenant_id
      AND v.id = rb.conversa_id
      AND v.status <> 'resolvida'
      AND ${MODO_IA_EM_VIGOR} = ${modoIa}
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
          AND p.mensagem_id IS DISTINCT FROM rb.mensagem_id
      )
  )
`;

/**
 * Grava a decisão e passa a rodada para `estado` (`concluida` ou `enviando`), só se a posse
 * ainda é desta execução e a conversa continua com o bot (`conversaSegueComOBot`): a IA pode
 * levar dezenas de segundos, e nesse tempo um atendente pode ter respondido, a conversa pode
 * ter transbordado, sido pausada, resolvida ou trocado de modo. `enviando` é a posse do envio:
 * só quem gravou chama o envio, o rascunho, o CRM e o transbordo.
 *
 * A conversa mudou: a rodada (da posse) fica `falhou` com `MOTIVOS_DA_RODADA.CONVERSA_MUDOU`,
 * sem decisão (não conta como a última decisão nem como transbordo) e sem entrega.
 *
 * @param {string} tenantId
 * @param {{
 *   rodadaId: string, tentativas: number, estado: string, modoIa: string | null,
 *   decisao: string, motivo: string, entrega: string, resposta: string | null,
 *   contextoVersao: string | null, modelo: string | null, custoCentavos: number | null,
 *   fontes?: object | null,
 * }} decisao
 * @returns {Promise<boolean | string>}  `true` gravou; `false` a posse é de outra execução;
 *   `MOTIVOS_DA_RODADA.CONVERSA_MUDOU` a conversa saiu do bot
 */
export function registrarDecisao(tenantId, decisao) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot rb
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
        fontes = ${decisao.fontes ? JSON.stringify(decisao.fontes) : null}::jsonb,
        tentativa_em = NULL
      WHERE
        rb.tenant_id = ${tenantId}::uuid
        AND rb.id = ${decisao.rodadaId}::uuid
        AND rb.estado = 'processando'
        AND rb.tentativas = ${decisao.tentativas}
        AND ${conversaSegueComOBot(decisao.modoIa)}
    `;

    if (alteradas > 0) {
      return true;
    }

    const encerradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot
      SET
        estado = 'falhou',
        modo_ia = ${decisao.modoIa},
        motivo = ${MOTIVOS_DA_RODADA.CONVERSA_MUDOU},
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

    return encerradas > 0 ? MOTIVOS_DA_RODADA.CONVERSA_MUDOU : false;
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
