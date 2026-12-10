/**
 * @file ADAPTER: prazo de aprovação (S1-D02, migration 0081): a configuração do dono, os
 * rascunhos vencidos e as trocas de estado condicionais da varredura.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import {
  SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO,
  TRANSBORDO_PENDENTE,
} from '#modules/nucleo/atendimento/bot/adapters/humano-na-conversa.sql.js';
import { MOTIVO_SUPERADO } from '#modules/nucleo/atendimento/bot/adapters/rascunhos.repository.js';
import { ESTADOS_DO_RASCUNHO } from '#modules/nucleo/atendimento/bot/rascunhos.constants.js';

import { MOTIVO_ENVIADO_PELO_PRAZO } from '../constants.js';

const { PENDENTE, ENVIANDO, VENCIDO, OBSOLETO } = ESTADOS_DO_RASCUNHO;

/**
 * @typedef {{ prazoMinutos: number | null, acao: string, atualizadoEm: Date }} ConfigDoPrazo
 *
 * @typedef {{ id: string, conversaId: string, canalId: string, leadId: string | null,
 *   modoIa: string, status: string, aguardandoHumano: boolean, janelaExpiraEm: Date | null,
 *   motivoSuperado: string | null }} RascunhoVencido
 */

/**
 * A configuração gravada; `null` sem linha.
 *
 * @param {string} tenantId
 * @returns {Promise<ConfigDoPrazo | null>}
 */
export function lerConfigDoPrazo(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {ConfigDoPrazo[]} */ (
      await tx.$queryRaw`
        SELECT
          prazo_minutos AS "prazoMinutos",
          acao,
          atualizado_em AS "atualizadoEm"
        FROM
          modulo_atendimento.config_prazo_aprovacao
        WHERE
          tenant_id = ${tenantId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * @param {string} tenantId
 * @param {{ prazoMinutos: number | null, acao: string, usuarioId: string }} config
 * @returns {Promise<void>}
 */
export function gravarConfigDoPrazo(tenantId, { prazoMinutos, acao, usuarioId }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.config_prazo_aprovacao (tenant_id, prazo_minutos, acao, atualizado_por)
      VALUES
        (${tenantId}::uuid, ${prazoMinutos}::int, ${acao}, ${usuarioId}::uuid)
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        prazo_minutos = EXCLUDED.prazo_minutos,
        acao = EXCLUDED.acao,
        atualizado_por = EXCLUDED.atualizado_por,
        atualizado_em = CURRENT_TIMESTAMP
    `;
  });
}

/**
 * O rascunho `r` passou do prazo da configuração `c`. Só o criado depois da última gravação da
 * configuração: mudar a ação não dispara o que já estava parado.
 */
const PASSOU_DO_PRAZO = Prisma.sql`
  c.tenant_id = r.tenant_id
  AND c.prazo_minutos IS NOT NULL
  AND r.created_at >= c.atualizado_em
  AND r.created_at <= CURRENT_TIMESTAMP - make_interval(mins => c.prazo_minutos)
`;

/**
 * Os pendentes do tenant com o prazo vencido, os mais antigos primeiro. `aguardandoHumano` é o
 * humano na conversa da rodada (S1-D07): transbordo pendente ou saída humana depois da última
 * devolução ao bot.
 *
 * @param {string} tenantId
 * @param {number} limite
 * @returns {Promise<RascunhoVencido[]>}
 */
export function listarRascunhosVencidos(tenantId, limite) {
  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {RascunhoVencido[]} */ (
        await tx.$queryRaw`
          SELECT
            r.id::text AS id,
            r.conversa_id::text AS "conversaId",
            v.canal_id::text AS "canalId",
            v.lead_id::text AS "leadId",
            v.modo_ia AS "modoIa",
            v.status,
            (
              ${TRANSBORDO_PENDENTE}
              OR ${SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO}
            ) AS "aguardandoHumano",
            v.janela_24h_expira_em AS "janelaExpiraEm",
            ${MOTIVO_SUPERADO} AS "motivoSuperado"
          FROM
            modulo_atendimento.rascunhos_bot r
            JOIN modulo_atendimento.config_prazo_aprovacao c ON ${PASSOU_DO_PRAZO}
            JOIN modulo_atendimento.rodadas_bot rb ON rb.tenant_id = r.tenant_id
            AND rb.id = r.rodada_id
            JOIN modulo_atendimento.conversas v ON v.tenant_id = r.tenant_id
            AND v.id = r.conversa_id
          WHERE
            r.tenant_id = ${tenantId}::uuid
            AND r.estado = ${PENDENTE}
          ORDER BY
            r.created_at,
            r.id
          LIMIT
            ${limite}::int
        `
      ),
  );
}

/**
 * Posse do envio pelo prazo: `pendente` → `enviando`, num comando só, conferindo de novo prazo e
 * ação, texto, rascunho não superado e a conversa (sombra, sem humano na conversa nem transbordo
 * pendente depois da última devolução, S1-D07; não resolvida, janela aberta). Pausa com prazo
 * deixa o modo `desativado`, fora daqui. Disputa com a aprovação de uma pessoa: só um dos dois
 * muda a linha.
 *
 * @param {string} tenantId
 * @param {{ rascunhoId: string, acao: string }} pedido
 * @returns {Promise<{ texto: string } | null>}
 */
export function tomarParaEnvioPeloPrazo(tenantId, { rascunhoId, acao }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ texto: string }[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.rascunhos_bot r
        SET
          estado = ${ENVIANDO},
          motivo = ${MOTIVO_ENVIADO_PELO_PRAZO},
          decidido_em = CURRENT_TIMESTAMP,
          prazo_vencido_em = CURRENT_TIMESTAMP
        FROM
          modulo_atendimento.rodadas_bot rb,
          modulo_atendimento.conversas v,
          modulo_atendimento.config_prazo_aprovacao c
        WHERE
          r.tenant_id = ${tenantId}::uuid
          AND r.id = ${rascunhoId}::uuid
          AND r.estado = ${PENDENTE}
          AND ${PASSOU_DO_PRAZO}
          AND c.acao = ${acao}
          AND rb.tenant_id = r.tenant_id
          AND rb.id = r.rodada_id
          AND rb.resposta IS NOT NULL
          AND v.tenant_id = r.tenant_id
          AND v.id = r.conversa_id
          AND v.modo_ia = 'shadow'
          AND v.status <> 'resolvida'
          AND NOT ${TRANSBORDO_PENDENTE}
          AND NOT ${SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO}
          AND v.janela_24h_expira_em > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
          AND ${MOTIVO_SUPERADO} IS NULL
        RETURNING
          rb.resposta AS texto
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * O envio pelo prazo foi recusado antes de gravar a mensagem: `enviando` → `vencido` (espera uma
 * pessoa). Se nesse meio tempo nasceu outro rascunho em aberto na conversa, este fica obsoleto.
 *
 * @param {string} tenantId
 * @param {string} rascunhoId
 * @returns {Promise<void>}
 */
export function segurarEnvioRecusado(tenantId, rascunhoId) {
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
          AND o.estado IN (${PENDENTE}, ${VENCIDO})
      )
    `;

    await tx.$executeRaw`
      UPDATE modulo_atendimento.rascunhos_bot r
      SET
        estado = CASE
          WHEN ${outroEmAberto} THEN ${OBSOLETO}
          ELSE ${VENCIDO}
        END,
        motivo = CASE
          WHEN ${outroEmAberto} THEN 'substituido'
        END,
        decidido_em = NULL
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.id = ${rascunhoId}::uuid
        AND r.estado = ${ENVIANDO}
    `;
  });
}

/**
 * O envio pelo prazo gravou a mensagem, mas a fila não a aceitou (R-25): nada saiu. `enviando` →
 * `pendente`, desfazendo a posse (`motivo`, `decidido_em` e `prazo_vencido_em`), para a próxima
 * varredura tentar de novo com outra mensagem. Se nesse meio tempo nasceu outro rascunho em aberto
 * na conversa, este fica obsoleto. Só muda quem continua `enviando`.
 *
 * @param {string} tenantId
 * @param {string} rascunhoId
 * @returns {Promise<boolean>}
 */
export function devolverAoPrazo(tenantId, rascunhoId) {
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
          AND o.estado IN (${PENDENTE}, ${VENCIDO})
      )
    `;

    const alteradas = await tx.$executeRaw`
      UPDATE modulo_atendimento.rascunhos_bot r
      SET
        estado = CASE
          WHEN ${outroEmAberto} THEN ${OBSOLETO}
          ELSE ${PENDENTE}
        END,
        motivo = CASE
          WHEN ${outroEmAberto} THEN 'substituido'
        END,
        decidido_em = NULL,
        prazo_vencido_em = NULL
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.id = ${rascunhoId}::uuid
        AND r.estado = ${ENVIANDO}
    `;

    return alteradas > 0;
  });
}

/**
 * `pendente` → `vencido`. Com `avisar`, reserva também o aviso ao cliente, uma vez por conversa
 * no período. Só quem muda a linha recebe resposta.
 *
 * @param {string} tenantId
 * @param {{ rascunhoId: string, avisar: boolean, periodoSegundos: number }} pedido
 * @returns {Promise<{ avisar: boolean } | null>}
 */
export function marcarVencido(tenantId, { rascunhoId, avisar, periodoSegundos }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ avisar: boolean | null }[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.rascunhos_bot r
        SET
          estado = ${VENCIDO},
          prazo_vencido_em = CURRENT_TIMESTAMP,
          cliente_avisado_em = CASE
            WHEN ${avisar}::boolean
            AND NOT EXISTS (
              SELECT
                1
              FROM
                modulo_atendimento.rascunhos_bot a
              WHERE
                a.tenant_id = r.tenant_id
                AND a.conversa_id = r.conversa_id
                AND a.cliente_avisado_em > CURRENT_TIMESTAMP - make_interval(secs => ${periodoSegundos})
            ) THEN CURRENT_TIMESTAMP
          END
        WHERE
          r.tenant_id = ${tenantId}::uuid
          AND r.id = ${rascunhoId}::uuid
          AND r.estado = ${PENDENTE}
        RETURNING
          (r.cliente_avisado_em IS NOT NULL) AS avisar
      `
    );

    return linhas[0] ? { avisar: linhas[0].avisar === true } : null;
  });
}

/**
 * O aviso não saiu: solta a reserva.
 *
 * @param {string} tenantId
 * @param {string} rascunhoId
 * @returns {Promise<void>}
 */
export function desfazerAvisoDoPrazo(tenantId, rascunhoId) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      UPDATE modulo_atendimento.rascunhos_bot
      SET
        cliente_avisado_em = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${rascunhoId}::uuid
    `;
  });
}
