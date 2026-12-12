/**
 * @file ADAPTER: rascunhos do modo sombra (`rascunhos_bot`, migration 0080). Cria o rascunho da
 * rodada, lê o pendente da conversa, torna obsoleto o que foi superado e faz as trocas de estado
 * condicionais (aprovar, devolver, concluir, assumir): só quem muda a linha segue.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import {
  ESTADOS_DO_RASCUNHO,
  ESTADOS_EM_ABERTO,
  MOTIVOS_DO_RASCUNHO_OBSOLETO,
} from '../rascunhos.constants.js';

const { PENDENTE, ENVIANDO, OBSOLETO, ASSUMIDO, VENCIDO } = ESTADOS_DO_RASCUNHO;
const EM_ABERTO = Prisma.join([...ESTADOS_EM_ABERTO]);

/**
 * Motivo pelo qual o rascunho da rodada `rb` foi superado, ou NULL: o cliente escreveu depois da
 * mensagem que abriu a rodada e depois de a rodada abrir (`nova_mensagem`; o que chegou antes
 * estava no histórico que a rodada leu, R-27), ou a equipe respondeu à mão (`resposta_manual`):
 * saída manual ou template enviado por uma pessoa (`usuario_id`), como em
 * `SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO`. Saída automática (boas-vindas, confirmação de opt-out) e
 * template de automação não superam.
 */
export const MOTIVO_SUPERADO = Prisma.sql`
  (
    SELECT
      CASE
        WHEN bool_or(n.direcao = 'entrada') THEN ${MOTIVOS_DO_RASCUNHO_OBSOLETO.NOVA_MENSAGEM}
        WHEN count(*) > 0 THEN ${MOTIVOS_DO_RASCUNHO_OBSOLETO.RESPOSTA_MANUAL}
      END
    FROM
      modulo_atendimento.mensagens n
      JOIN modulo_atendimento.mensagens o ON o.tenant_id = rb.tenant_id
      AND o.id = rb.mensagem_id
    WHERE
      n.tenant_id = rb.tenant_id
      AND n.conversa_id = rb.conversa_id
      AND (
        n.direcao = 'entrada'
        OR n.tipo_envio = 'manual'
        OR (
          n.tipo_envio = 'template_hsm'
          AND n.usuario_id IS NOT NULL
        )
      )
      AND (n.created_at, n.seq) > (o.created_at, o.seq)
      AND (
        n.direcao <> 'entrada'
        OR n.created_at >= rb.created_at
      )
  )
`;

/**
 * @typedef {{
 *   id: string, conversaId: string, rodadaId: string, estado: string, texto: string | null,
 *   textoEditado: string | null, decididoPorId: string | null, decididoPorNome: string | null,
 *   decididoEm: Date | null, mensagemId: string | null, motivo: string | null, criadoEm: Date,
 *   motivoSuperado: string | null, interativa: object | null,
 * }} LinhaDoRascunho
 */

/** @param {Prisma.Sql} condicao */
const selecionarRascunhos = (condicao) => Prisma.sql`
  SELECT
    r.id::text AS id,
    r.conversa_id::text AS "conversaId",
    r.rodada_id::text AS "rodadaId",
    r.estado,
    rb.resposta AS texto,
    r.texto_editado AS "textoEditado",
    r.decidido_por::text AS "decididoPorId",
    u.nome AS "decididoPorNome",
    r.decidido_em AS "decididoEm",
    r.mensagem_id::text AS "mensagemId",
    r.motivo,
    r.created_at AS "criadoEm",
    rb.fontes -> 'interativa' AS interativa,
    ${MOTIVO_SUPERADO} AS "motivoSuperado"
  FROM
    modulo_atendimento.rascunhos_bot r
    JOIN modulo_atendimento.rodadas_bot rb ON rb.tenant_id = r.tenant_id
    AND rb.id = r.rodada_id
    LEFT JOIN public.usuarios u ON u.tenant_id = r.tenant_id
    AND u.id = r.decidido_por
  WHERE
    ${condicao}
`;

/**
 * Cria o rascunho da rodada. Já superado na criação (o cliente escreveu enquanto o bot pensava),
 * nasce `obsoleto`; senão nasce `pendente` e torna obsoleto o pendente anterior da conversa.
 * A rodada que já tem rascunho não cria outro: `null`.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, rodadaId: string }} pedido
 * @returns {Promise<{ id: string, estado: string } | null>}
 */
export function criarRascunho(tenantId, { conversaId, rodadaId }) {
  return getTenantClient(tenantId, async (tx) => {
    const [rodada] = /** @type {{ motivoSuperado: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          ${MOTIVO_SUPERADO} AS "motivoSuperado"
        FROM
          modulo_atendimento.rodadas_bot rb
        WHERE
          rb.tenant_id = ${tenantId}::uuid
          AND rb.id = ${rodadaId}::uuid
          AND rb.conversa_id = ${conversaId}::uuid
      `
    );

    if (!rodada) {
      return null;
    }

    const superado = rodada.motivoSuperado ?? null;

    if (!superado) {
      await tx.$executeRaw`
        UPDATE modulo_atendimento.rascunhos_bot
        SET
          estado = ${OBSOLETO},
          motivo = ${MOTIVOS_DO_RASCUNHO_OBSOLETO.SUBSTITUIDO}
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND estado IN (${EM_ABERTO})
          AND rodada_id <> ${rodadaId}::uuid
      `;
    }

    const criados = /** @type {{ id: string, estado: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.rascunhos_bot (tenant_id, conversa_id, rodada_id, estado, motivo)
        VALUES
          (${tenantId}::uuid, ${conversaId}::uuid, ${rodadaId}::uuid, ${superado ? OBSOLETO : PENDENTE}, ${superado})
        ON CONFLICT (tenant_id, rodada_id) DO NOTHING
        RETURNING
          id::text,
          estado
      `
    );

    return criados[0] ?? null;
  });
}

/**
 * Os pendentes da conversa que foram superados passam a `obsoleto` com o motivo.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<string[]>} os ids que mudaram
 */
export function obsoletarSuperados(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.rascunhos_bot r
        SET
          estado = ${OBSOLETO},
          motivo = s.motivo
        FROM
          (
            SELECT
              r2.id,
              ${MOTIVO_SUPERADO} AS motivo
            FROM
              modulo_atendimento.rascunhos_bot r2
              JOIN modulo_atendimento.rodadas_bot rb ON rb.tenant_id = r2.tenant_id
              AND rb.id = r2.rodada_id
            WHERE
              r2.tenant_id = ${tenantId}::uuid
              AND r2.conversa_id = ${conversaId}::uuid
              AND r2.estado IN (${EM_ABERTO})
          ) s
        WHERE
          r.tenant_id = ${tenantId}::uuid
          AND r.id = s.id
          AND r.estado IN (${EM_ABERTO})
          AND s.motivo IS NOT NULL
        RETURNING
          r.id::text
      `
    );

    return linhas.map((linha) => linha.id);
  });
}

/**
 * A conversa existe no tenant? Com o responsável (para a visibilidade e o "primeiro a aprovar
 * assume").
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<{ responsavelId: string | null } | null>}
 */
export function lerDonoDaConversa(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ responsavelId: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          usuario_atribuido_id::text AS "responsavelId"
        FROM
          modulo_atendimento.conversas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${conversaId}::uuid
      `
    );

    return linhas[0] ? { responsavelId: linhas[0].responsavelId ?? null } : null;
  });
}

/**
 * O rascunho pendente da conversa, ou `null`.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<LinhaDoRascunho | null>}
 */
export function lerRascunhoPendente(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {LinhaDoRascunho[]} */ (
      await tx.$queryRaw`
        ${selecionarRascunhos(Prisma.sql`
          r.tenant_id = ${tenantId}::uuid
          AND r.conversa_id = ${conversaId}::uuid
          AND r.estado IN (${EM_ABERTO})
        `)}
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Um rascunho da conversa, em qualquer estado, ou `null`.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, rascunhoId: string }} pedido
 * @returns {Promise<LinhaDoRascunho | null>}
 */
export function lerRascunho(tenantId, { conversaId, rascunhoId }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {LinhaDoRascunho[]} */ (
      await tx.$queryRaw`
        ${selecionarRascunhos(Prisma.sql`
          r.tenant_id = ${tenantId}::uuid
          AND r.conversa_id = ${conversaId}::uuid
          AND r.id = ${rascunhoId}::uuid
        `)}
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Toma o rascunho para enviar: `pendente` ou `vencido` → `enviando`, só se não foi superado e há texto (o
 * editado ou o da rodada). É a posse do envio: das chamadas simultâneas, só uma recebe o texto.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, rascunhoId: string, usuarioId: string,
 *   textoEditado: string | null }} pedido
 * @returns {Promise<{ texto: string, interativa?: object } | null>}
 */
export function tomarParaEnvio(tenantId, { conversaId, rascunhoId, usuarioId, textoEditado }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ texto: string, interativa: object | null }[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.rascunhos_bot r
        SET
          estado = ${ENVIANDO},
          texto_editado = ${textoEditado},
          decidido_por = ${usuarioId}::uuid,
          decidido_em = CURRENT_TIMESTAMP
        FROM
          modulo_atendimento.rodadas_bot rb
        WHERE
          r.tenant_id = ${tenantId}::uuid
          AND r.id = ${rascunhoId}::uuid
          AND r.conversa_id = ${conversaId}::uuid
          AND r.estado IN (${EM_ABERTO})
          AND rb.tenant_id = r.tenant_id
          AND rb.id = r.rodada_id
          AND COALESCE(${textoEditado}::text, rb.resposta) IS NOT NULL
          AND ${MOTIVO_SUPERADO} IS NULL
        RETURNING
          COALESCE(${textoEditado}::text, rb.resposta) AS texto,
          rb.fontes -> 'interativa' AS interativa
      `
    );

    const posse = linhas[0];

    if (!posse) {
      return null;
    }

    // `interativa` só aparece quando o rascunho leva botões ou lista (S2-A12).
    return posse.interativa ? posse : { texto: posse.texto };
  });
}

/**
 * O envio recusou antes de gravar a mensagem (janela fechada, validação): `enviando` →
 * `pendente` (ou `vencido`, se o prazo já foi tratado), sem quem decidiu. Se nesse meio tempo
 * nasceu outro rascunho em aberto na conversa, este fica `obsoleto` (`substituido`): o índice
 * único de um em aberto por conversa (0081) não deixaria voltar.
 *
 * @param {string} tenantId
 * @param {string} rascunhoId
 * @returns {Promise<boolean>}
 */
export function devolverParaPendente(tenantId, rascunhoId) {
  return getTenantClient(tenantId, async (tx) => {
    const outroEmAberto = Prisma.sql`
      EXISTS (
        SELECT
          1
        FROM
          modulo_atendimento.rascunhos_bot o
        WHERE
          o.tenant_id = r.tenant_id
          AND o.conversa_id = r.conversa_id
          AND o.id <> r.id
          AND o.estado IN (${EM_ABERTO})
      )
    `;

    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rascunhos_bot r
      SET
        estado = CASE
          WHEN ${outroEmAberto} THEN ${OBSOLETO}
          WHEN r.prazo_vencido_em IS NULL THEN ${PENDENTE}
          ELSE ${VENCIDO}
        END,
        motivo = CASE
          WHEN ${outroEmAberto} THEN ${MOTIVOS_DO_RASCUNHO_OBSOLETO.SUBSTITUIDO}
          ELSE r.motivo
        END,
        texto_editado = NULL,
        decidido_por = NULL,
        decidido_em = NULL
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.id = ${rascunhoId}::uuid
        AND r.estado = ${ENVIANDO}
    `;

    return alteradas > 0;
  });
}

/**
 * O envio gravou a mensagem: `enviando` → `aprovado` ou `editado`, com a mensagem; a rodada
 * ganha a mensagem de saída (auditoria, S1-D09). Uma transação.
 *
 * @param {string} tenantId
 * @param {{ rascunhoId: string, estado: string, mensagemId: string }} pedido
 * @returns {Promise<boolean>}
 */
export function concluirEnvioDoRascunho(tenantId, { rascunhoId, estado, mensagemId }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ rodadaId: string }[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.rascunhos_bot
        SET
          estado = ${estado},
          mensagem_id = ${mensagemId}::uuid
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${rascunhoId}::uuid
          AND estado = ${ENVIANDO}
        RETURNING
          rodada_id::text AS "rodadaId"
      `
    );

    if (!linhas[0]) {
      return false;
    }

    await tx.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot
      SET
        resposta_mensagem_id = ${mensagemId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${linhas[0].rodadaId}::uuid
        AND resposta_mensagem_id IS NULL
    `;

    return true;
  });
}

/**
 * A pessoa assume a resposta: `pendente` → `assumido` (nada é enviado).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, rascunhoId: string, usuarioId: string }} pedido
 * @returns {Promise<boolean>}
 */
export function assumirRascunho(tenantId, { conversaId, rascunhoId, usuarioId }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rascunhos_bot
      SET
        estado = ${ASSUMIDO},
        decidido_por = ${usuarioId}::uuid,
        decidido_em = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${rascunhoId}::uuid
        AND conversa_id = ${conversaId}::uuid
        AND estado IN (${EM_ABERTO})
    `;

    return alteradas > 0;
  });
}

/**
 * Marca um pendente como obsoleto (achado superado na leitura ou na aprovação).
 *
 * @param {string} tenantId
 * @param {{ rascunhoId: string, motivo: string }} pedido
 * @returns {Promise<boolean>}
 */
export function marcarObsoleto(tenantId, { rascunhoId, motivo }) {
  return getTenantClient(tenantId, async (tx) => {
    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rascunhos_bot
      SET
        estado = ${OBSOLETO},
        motivo = ${motivo}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${rascunhoId}::uuid
        AND estado IN (${EM_ABERTO})
    `;

    return alteradas > 0;
  });
}
