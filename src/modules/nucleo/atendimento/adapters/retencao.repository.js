/**
 * @file Repositório do expurgo por prazo: o que venceu (conversa e mídia), a simulação e a limpeza.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import {
  ANONIMIZACAO_DO_CONTATO,
  DIRECOES_DA_MENSAGEM,
  ERROS_DA_MENSAGEM,
  TIPOS_COM_MIDIA,
} from '../constants.js';
import { ehArquivoDoCatalogo, limparContatos, limparConversas } from './anonimizacao.repository.js';

/**
 * ADAPTER: o que o expurgo (S0-12, S3-F03) lê e limpa em `modulo_atendimento`. Só ids e contagens:
 * nenhum conteúdo de mensagem sobe para o service.
 *
 * - Conversa vencida: a última mensagem (ou a criação, se nunca teve mensagem) é anterior a `agora`
 *   menos o prazo, e ela ainda não foi anonimizada (ou recebeu mensagem depois disso).
 * - Mídia vencida: o arquivo de mensagem de conversa parada há mais que o prazo da mídia. Como esse
 *   prazo nunca passa do da conversa, toda conversa vencida perde a mídia antes do texto. Conversa em
 *   uso não perde nada, por mais antiga que seja. O arquivo do catálogo da empresa
 *   (`arquivos_enviaveis`) nunca é apagado: só o vínculo.
 * - A conta de meses é do Postgres (`make_interval`), que respeita o tamanho de cada mês.
 *
 * A simulação e a limpeza usam as MESMAS condições: o que uma conta é o que a outra faz.
 *
 * @typedef {{ agora: Date, mesesConversa: number, mesesMidia: number }} Filtro
 */

/** Um lote com muitas mensagens passa dos 5 s padrão do Prisma. */
const TEMPO_DA_TRANSACAO_MS = 60_000;

/**
 * @param {Date} agora
 * @param {number} meses
 */
const corte = (agora, meses) =>
  Prisma.sql`(${agora.toISOString()}::timestamptz - make_interval(months => ${meses}::int)) AT TIME ZONE 'UTC'`;

/** Desde quando a conversa `v` está parada. */
const PARADA_DESDE = Prisma.sql`COALESCE(v.ultima_mensagem_em, v.created_at)`;

/** A conversa `v` já perdeu o conteúdo e nada chegou depois. */
const JA_ANONIMIZADA = Prisma.sql`(
  v.anonimizada_em IS NOT NULL
  AND (
    v.ultima_mensagem_em IS NULL
    OR v.ultima_mensagem_em <= v.anonimizada_em AT TIME ZONE 'UTC'
  )
)`;

/**
 * A conversa `v` venceu e ainda tem o que limpar.
 *
 * @param {Filtro} filtro
 */
const conversaVencida = ({ agora, mesesConversa }) => Prisma.sql`(
  ${PARADA_DESDE} < ${corte(agora, mesesConversa)}
  AND NOT ${JA_ANONIMIZADA}
)`;

/**
 * A mensagem `m`, da conversa `v`, tem mídia e ela venceu.
 *
 * @param {Filtro} filtro
 */
const midiaVencida = ({ agora, mesesMidia }) => Prisma.sql`(
  m.arquivo_id IS NOT NULL
  AND ${PARADA_DESDE} < ${corte(agora, mesesMidia)}
)`;

/**
 * Conta o que a limpeza faria agora com estes prazos, sem mudar nada.
 *
 * @param {string} tenantId
 * @param {Filtro} filtro
 * @returns {Promise<{
 *   conversas: number, mensagens: number, midias: number, contatos: number,
 *   maisAntigaEm: Date | null,
 * }>}
 */
export function simularExpurgo(tenantId, filtro) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH
        vencidas AS (
          SELECT
            v.id,
            v.contato_id,
            ${PARADA_DESDE} AS referencia
          FROM
            modulo_atendimento.conversas v
          WHERE
            v.tenant_id = ${tenantId}::uuid
            AND ${conversaVencida(filtro)}
        ),
        midias AS (
          SELECT
            ${PARADA_DESDE} AS referencia
          FROM
            modulo_atendimento.mensagens m
            JOIN modulo_atendimento.conversas v ON v.tenant_id = m.tenant_id
            AND v.id = m.conversa_id
          WHERE
            m.tenant_id = ${tenantId}::uuid
            AND ${midiaVencida(filtro)}
        )
      SELECT
        (
          SELECT
            count(*)
          FROM
            vencidas
        )::int AS conversas,
        (
          SELECT
            count(*)
          FROM
            modulo_atendimento.mensagens m
          WHERE
            m.tenant_id = ${tenantId}::uuid
            AND m.conversa_id IN (
              SELECT
                id
              FROM
                vencidas
            )
        )::int AS mensagens,
        (
          SELECT
            count(*)
          FROM
            midias
        )::int AS midias,
        (
          SELECT
            count(*)
          FROM
            modulo_atendimento.contatos_canal c
          WHERE
            c.tenant_id = ${tenantId}::uuid
            AND c.id IN (
              SELECT
                contato_id
              FROM
                vencidas
            )
            AND c.identificador_externo <> ${ANONIMIZACAO_DO_CONTATO.PREFIXO}::text || c.id::text
            AND NOT EXISTS (
              SELECT
                1
              FROM
                modulo_atendimento.conversas v
              WHERE
                v.tenant_id = c.tenant_id
                AND v.contato_id = c.id
                AND NOT ${JA_ANONIMIZADA}
                AND NOT ${conversaVencida(filtro)}
            )
        )::int AS contatos,
        LEAST(
          (
            SELECT
              min(referencia)
            FROM
              vencidas
          ),
          (
            SELECT
              min(referencia)
            FROM
              midias
          )
        ) AS "maisAntigaEm"
    `;

    return /** @type {any[]} */ (linhas)[0];
  });
}

/**
 * Até `limite` mensagens com mídia vencida, as mais antigas primeiro. `apagavel`: o arquivo pode sair
 * do armazenamento (não é do catálogo nem de mensagem cuja mídia ainda está no prazo).
 *
 * @param {string} tenantId
 * @param {Filtro & { limite: number }} filtro
 * @returns {Promise<{ id: string, arquivoId: string, apagavel: boolean }[]>}
 */
export function listarMidiasVencidas(tenantId, { limite, ...filtro }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        m.id::text AS id,
        m.arquivo_id::text AS "arquivoId",
        (
          NOT ${ehArquivoDoCatalogo()}
          AND NOT EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.mensagens o
              JOIN modulo_atendimento.conversas ov ON ov.tenant_id = o.tenant_id
              AND ov.id = o.conversa_id
            WHERE
              o.tenant_id = m.tenant_id
              AND o.arquivo_id = m.arquivo_id
              AND COALESCE(ov.ultima_mensagem_em, ov.created_at) >= ${corte(filtro.agora, filtro.mesesMidia)}
          )
        ) AS apagavel
      FROM
        modulo_atendimento.mensagens m
        JOIN modulo_atendimento.conversas v ON v.tenant_id = m.tenant_id
        AND v.id = m.conversa_id
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND ${midiaVencida(filtro)}
      ORDER BY
        m.created_at,
        m.id
      LIMIT
        ${limite}::int
    `,
  );
}

/**
 * Tira a mídia das mensagens: sem `arquivo_id`, e o que o bot leu nela também sai. A recebida fica
 * `midia_indisponivel`, para o job de mídia não baixar de novo. Texto e transcrição ficam.
 *
 * @param {string} tenantId
 * @param {string[]} mensagemIds
 * @returns {Promise<number>} mensagens que perderam a mídia
 */
export function desligarMidias(tenantId, mensagemIds) {
  return getTenantClient(tenantId, async (tx) => {
    const mudadas = await tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens m
      SET
        arquivo_id = NULL,
        erro_codigo = CASE
          WHEN m.direcao = ${DIRECOES_DA_MENSAGEM.ENTRADA}
          AND m.tipo = ANY (${[...TIPOS_COM_MIDIA]}::VARCHAR[])
          AND m.erro_codigo IS NULL THEN ${ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL}
          ELSE m.erro_codigo
        END
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND m.id = ANY (${mensagemIds}::UUID[])
        AND m.arquivo_id IS NOT NULL
    `;

    await tx.$executeRaw`
      DELETE FROM modulo_atendimento.leituras_de_imagem li
      WHERE
        li.tenant_id = ${tenantId}::uuid
        AND li.mensagem_id = ANY (${mensagemIds}::UUID[])
    `;

    return mudadas;
  });
}

/**
 * Até `limite` conversas vencidas, as mais antigas primeiro.
 *
 * @param {string} tenantId
 * @param {Filtro & { limite: number }} filtro
 * @returns {Promise<{ id: string, contatoId: string }[]>}
 */
export function listarConversasVencidas(tenantId, { limite, ...filtro }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        v.id::text AS id,
        v.contato_id::text AS "contatoId"
      FROM
        modulo_atendimento.conversas v
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND ${conversaVencida(filtro)}
      ORDER BY
        COALESCE(v.ultima_mensagem_em, v.created_at),
        v.id
      LIMIT
        ${limite}::int
    `,
  );
}

/**
 * Anonimiza as conversas numa transação e, dos contatos delas, os que ficaram sem nenhuma conversa
 * com conteúdo. Os contatos são travados primeiro (a entrada também começa por eles) e o vencimento é
 * conferido de novo sob a trava: a conversa que recebeu mensagem desde a listagem fica com o texto.
 *
 * `mensagens` conta todas as das conversas limpas, como a simulação.
 *
 * @param {string} tenantId
 * @param {{ id: string, contatoId: string }[]} conversas
 * @param {Filtro} filtro
 * @returns {Promise<{ conversas: number, mensagens: number, contatos: number }>}
 */
export function anonimizarConversasVencidas(tenantId, conversas, filtro) {
  const contatoIds = [...new Set(conversas.map(({ contatoId }) => contatoId))];
  const candidatas = conversas.map(({ id }) => id);

  return getTenantClient(
    tenantId,
    async (tx) => {
      await tx.$queryRaw`
        SELECT
          c.id::text AS id
        FROM
          modulo_atendimento.contatos_canal c
        WHERE
          c.tenant_id = ${tenantId}::uuid
          AND c.id = ANY (${contatoIds}::UUID[])
        ORDER BY
          c.id
        FOR UPDATE
      `;

      const travadas = /** @type {{ id: string }[]} */ (
        await tx.$queryRaw`
          SELECT
            v.id::text AS id
          FROM
            modulo_atendimento.conversas v
          WHERE
            v.tenant_id = ${tenantId}::uuid
            AND v.id = ANY (${candidatas}::UUID[])
            AND ${conversaVencida(filtro)}
          ORDER BY
            v.id
          FOR UPDATE
        `
      );

      if (travadas.length === 0) {
        return { conversas: 0, mensagens: 0, contatos: 0 };
      }

      const ids = travadas.map(({ id }) => id);

      await limparConversas(tx, tenantId, ids, { em: filtro.agora });

      const [{ mensagens }] = /** @type {{ mensagens: number }[]} */ (
        await tx.$queryRaw`
          SELECT
            count(*)::int AS mensagens
          FROM
            modulo_atendimento.mensagens m
          WHERE
            m.tenant_id = ${tenantId}::uuid
            AND m.conversa_id = ANY (${ids}::UUID[])
        `
      );

      const semConteudo = /** @type {{ id: string }[]} */ (
        await tx.$queryRaw`
          SELECT
            c.id::text AS id
          FROM
            modulo_atendimento.contatos_canal c
          WHERE
            c.tenant_id = ${tenantId}::uuid
            AND c.id = ANY (${contatoIds}::UUID[])
            AND NOT EXISTS (
              SELECT
                1
              FROM
                modulo_atendimento.conversas v
              WHERE
                v.tenant_id = c.tenant_id
                AND v.contato_id = c.id
                AND NOT ${JA_ANONIMIZADA}
            )
        `
      );

      const contatos = await limparContatos(
        tx,
        tenantId,
        semConteudo.map(({ id }) => id),
      );

      return { conversas: ids.length, mensagens, contatos };
    },
    { timeout: TEMPO_DA_TRANSACAO_MS },
  );
}
