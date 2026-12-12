/**
 * @file ADAPTER: sinais do guia de configuração (M3 da sprint de negócio) que vêm do atendimento.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import {
  DIRECOES_DA_MENSAGEM,
  ESTADOS_DO_CANAL,
  STATUS_DE_ENTREGA,
  TIPOS_DE_CANAL,
  TIPOS_DE_ENVIO,
} from '../constants.js';
import { ESTADOS_DO_ENVIO } from '../envio/constants.js';

/**
 * Decisões do dono (11/12), uma por chave do registro do core
 * (`#core/onboarding/checklist.js`):
 *
 * - `whatsapp_conectado`: um canal de WhatsApp ativo;
 * - `lead_respondido`: uma saída humana ou do bot (`manual`, `ia`) enviada de
 *   verdade. Texto automático e template não contam;
 * - `bot_configurado`: bot ligado na chave geral E persona salva;
 * - `horario_configurado`: um intervalo de atendimento cadastrado.
 *
 * @param {string} tenantId
 * @returns {Promise<Record<string, boolean>>}
 */
export function lerSinaisDeOnboarding(tenantId) {
  const respostas = [TIPOS_DE_ENVIO.MANUAL, TIPOS_DE_ENVIO.IA];

  return getTenantClient(tenantId, async (tx) => {
    const [sinais] = await tx.$queryRaw`
      SELECT
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.canais
          WHERE
            tenant_id = ${tenantId}::uuid
            AND tipo = ${TIPOS_DE_CANAL.WHATSAPP}
            AND estado = ${ESTADOS_DO_CANAL.ATIVO}
        ) AS whatsapp_conectado,
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.mensagens
          WHERE
            tenant_id = ${tenantId}::uuid
            AND direcao = ${DIRECOES_DA_MENSAGEM.SAIDA}
            AND tipo_envio = ANY (${respostas}::VARCHAR[])
            AND envio_estado = ${ESTADOS_DO_ENVIO.ENVIADO}
            AND status_entrega <> ${STATUS_DE_ENTREGA.FALHOU}
        ) AS lead_respondido,
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.config_bot cb
            JOIN modulo_atendimento.persona p ON p.tenant_id = cb.tenant_id
          WHERE
            cb.tenant_id = ${tenantId}::uuid
            AND cb.ligado
        ) AS bot_configurado,
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.horario_atendimento
          WHERE
            tenant_id = ${tenantId}::uuid
        ) AS horario_configurado
    `;

    return sinais;
  });
}
