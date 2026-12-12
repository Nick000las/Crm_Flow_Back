/**
 * @file ADAPTER: envios de formulário pela conversa (`modulo_atendimento.conversa_formularios`,
 * migration 0156). Só ids e datas: nada de resposta, de dado de saúde ou de token.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { JANELA_DE_REENVIO_SEGUNDOS } from '../constants.js';

/**
 * @typedef {{
 *   id: string, formulario_id: string, link_id: string | null, mensagem_id: string | null,
 *   usuario_id: string | null, created_at: Date,
 * }} EnvioLinha
 */

/**
 * Reserva o envio sob a trava da conversa (uma por vez). Antes, procura um envio do mesmo
 * formulário nesta conversa dentro da janela de reenvio: se achou um concluído, devolve-o (não
 * manda de novo); se achou uma reserva ainda sem mensagem, devolve `em_andamento`.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, formularioId: string, usuarioId: string | null }} dados
 * @returns {Promise<
 *   | { tipo: 'reservada', id: string }
 *   | { tipo: 'recente', envio: EnvioLinha }
 *   | { tipo: 'em_andamento' }
 * >}
 */
export function reservarEnvio(tenantId, { conversaId, formularioId, usuarioId }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$queryRaw`
      SELECT
        1
      FROM
        modulo_atendimento.conversas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
      FOR UPDATE
    `;

    const [recente] = /** @type {EnvioLinha[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text,
          formulario_id::text,
          link_id::text,
          mensagem_id::text,
          usuario_id::text,
          created_at
        FROM
          modulo_atendimento.conversa_formularios
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
          AND formulario_id = ${formularioId}::uuid
          AND created_at > CURRENT_TIMESTAMP - make_interval(secs => ${JANELA_DE_REENVIO_SEGUNDOS})
        ORDER BY
          created_at DESC
        LIMIT
          1
      `
    );

    if (recente?.mensagem_id) {
      return { tipo: 'recente', envio: recente };
    }

    if (recente) {
      return { tipo: 'em_andamento' };
    }

    const [reserva] = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.conversa_formularios (tenant_id, conversa_id, formulario_id, usuario_id)
        VALUES
          (${tenantId}::uuid, ${conversaId}::uuid, ${formularioId}::uuid, ${usuarioId}::uuid)
        RETURNING
          id::text
      `
    );

    return { tipo: 'reservada', id: reserva.id };
  });
}

/**
 * Desfaz a reserva quando o envio não saiu (o atendente tenta de novo).
 *
 * @param {string} tenantId
 * @param {string} envioId
 */
export function apagarReserva(tenantId, envioId) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        DELETE FROM modulo_atendimento.conversa_formularios
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${envioId}::uuid
          AND mensagem_id IS NULL
      `,
  );
}

/**
 * Fecha a reserva com o link e a mensagem que saíram.
 *
 * @param {string} tenantId
 * @param {string} envioId
 * @param {{ linkId: string, mensagemId: string }} dados
 */
export function concluirEnvio(tenantId, envioId, { linkId, mensagemId }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        UPDATE modulo_atendimento.conversa_formularios
        SET
          link_id = ${linkId}::uuid,
          mensagem_id = ${mensagemId}::uuid
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${envioId}::uuid
          AND mensagem_id IS NULL
      `,
  );
}

/**
 * Envios concluídos da conversa, do mais novo para o mais antigo (reservas ficam de fora).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {number} limite
 * @returns {Promise<EnvioLinha[]>}
 */
export function listarEnviosDaConversa(tenantId, conversaId, limite) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        formulario_id::text,
        link_id::text,
        mensagem_id::text,
        usuario_id::text,
        created_at
      FROM
        modulo_atendimento.conversa_formularios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND conversa_id = ${conversaId}::uuid
        AND mensagem_id IS NOT NULL
      ORDER BY
        created_at DESC,
        id DESC
      LIMIT
        ${limite}
    `,
  );
}
