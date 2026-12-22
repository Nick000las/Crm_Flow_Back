/**
 * @file ADAPTER: o que o e-mail do lead (M6.4) lê e escreve antes de saber o tenant, pelo admin:
 * a fila `public.emails_entrada`, de quem é cada endereço e quais tenants têm o que manter.
 */
import { getAdminClient } from '#core/db/tenantClient.js';
import { TENANT_STATUS } from '#shared/constants/index.js';

import { ESTADO_COPIA, ESTADO_EMAIL_DO_LEAD, MOTIVO_ANEXO } from '../constants.js';

const FIRST_RESULT_INDEX = 0;
const PENDENTE = 'pendente';
const PROCESSADO = 'processado';
const FALHOU = 'falhou';

/**
 * O mesmo aviso repetido entra uma vez. O prazo usa o relógio do servidor, o mesmo que o lê: o do
 * banco pode estar adiantado.
 *
 * @param {string} provedorId
 * @param {Date} agora
 */
export function inserirEntrada(provedorId, agora) {
  return getAdminClient().$executeRaw`
    INSERT INTO
      public.emails_entrada (provedor_id, proxima_tentativa_em)
    VALUES
      (${provedorId}, ${agora})
    ON CONFLICT (provedor_id) DO NOTHING
  `;
}

/**
 * Reserva o próximo aviso vencido até `reservaAte`; se o processo cair, ele volta sozinho.
 *
 * @param {{ agora: Date, reservaAte: Date, prefixoDoId?: string }} pedido
 * @returns {Promise<{ id: string, provedor_id: string, tentativas: number } | undefined>}
 */
export async function reservarEntrada({ agora, reservaAte, prefixoDoId = '' }) {
  const linhas = await getAdminClient().$queryRaw`
    UPDATE public.emails_entrada
    SET
      proxima_tentativa_em = ${reservaAte},
      tentativas = tentativas + 1
    WHERE
      id = (
        SELECT
          id
        FROM
          public.emails_entrada
        WHERE
          estado = ${PENDENTE}
          AND proxima_tentativa_em <= ${agora}
          AND starts_with(provedor_id, ${prefixoDoId})
        ORDER BY
          proxima_tentativa_em
        LIMIT
          1
        FOR UPDATE
          SKIP LOCKED
      )
    RETURNING
      id::text,
      provedor_id,
      tentativas
  `;

  return linhas[FIRST_RESULT_INDEX];
}

/**
 * Só quem ainda tem a reserva conclui: o aviso reaberto enquanto era processado continua na fila.
 *
 * @param {{ id: string, reservaAte: Date }} reserva
 */
export function concluirEntrada({ id, reservaAte }) {
  return getAdminClient().$executeRaw`
    UPDATE public.emails_entrada
    SET
      estado = ${PROCESSADO},
      erro = NULL
    WHERE
      id = ${id}::uuid
      AND proxima_tentativa_em = ${reservaAte}
  `;
}

/**
 * @param {{ id: string, reservaAte: Date }} reserva
 * @param {{ erro: string, proximaEm: Date | null }} falha  `null`: desiste
 * @returns {Promise<number>} 0: o aviso foi reaberto e tem as tentativas de novo
 */
export function falharEntrada({ id, reservaAte }, { erro, proximaEm }) {
  return getAdminClient().$executeRaw`
    UPDATE public.emails_entrada
    SET
      estado = ${proximaEm ? PENDENTE : FALHOU},
      erro = ${erro},
      proxima_tentativa_em = COALESCE(${proximaEm}::timestamptz, proxima_tentativa_em)
    WHERE
      id = ${id}::uuid
      AND proxima_tentativa_em = ${reservaAte}
  `;
}

/**
 * Põe o aviso de volta na fila, para baixar os anexos do e-mail que saiu da triagem.
 *
 * @param {string} provedorId
 * @param {Date} agora
 */
export function reabrirEntrada(provedorId, agora) {
  return getAdminClient().$executeRaw`
    INSERT INTO
      public.emails_entrada (provedor_id, proxima_tentativa_em)
    VALUES
      (${provedorId}, ${agora})
    ON CONFLICT (provedor_id) DO UPDATE
    SET
      estado = ${PENDENTE},
      tentativas = 0,
      proxima_tentativa_em = EXCLUDED.proxima_tentativa_em
  `;
}

/**
 * A fila desistiu: os anexos que faltavam ganham o motivo. Os da triagem ainda podem ser pedidos.
 *
 * @param {string} provedorId
 */
export function desistirDosAnexos(provedorId) {
  return getAdminClient().$executeRaw`
    UPDATE modulo_crm.crm_email_anexo a
    SET
      motivo = ${MOTIVO_ANEXO.FALHA_AO_BAIXAR}
    FROM
      modulo_crm.crm_email e
    WHERE
      e.provedor_id = ${provedorId}
      AND e.lead_id IS NOT NULL
      AND a.email_id = e.id
      AND a.arquivo_id IS NULL
      AND a.motivo IS NULL
  `;
}

/** @param {Date} antesDe */
export function apagarEntradasAntigas(antesDe) {
  return getAdminClient().$executeRaw`
    DELETE FROM public.emails_entrada
    WHERE
      estado <> ${PENDENTE}
      AND criado_em < ${antesDe}
  `;
}

/**
 * De quem são os endereços, o atual e os antigos. O de empresa excluída não é de ninguém.
 *
 * @param {string[]} enderecos
 * @returns {Promise<{ endereco: string, tenant_id: string }[]>}
 */
export function buscarTenantsDosEnderecos(enderecos) {
  return getAdminClient().$queryRaw`
    SELECT
      endereco,
      tenant_id::text
    FROM
      modulo_crm.crm_email_endereco
    WHERE
      endereco = ANY (${enderecos}::TEXT[])
      AND tenant_id IS NOT NULL
  `;
}

/** @param {string} tenantId */
export function buscarDadosDeEnvio(tenantId) {
  return getAdminClient().tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { nome: true, fusoHorario: true, limiteEmailsDia: true },
  });
}

/**
 * Os tenants com envio preso, cópia por mandar, triagem vencida ou anexo solto. Cancelado entra
 * (é prazo de retenção), suspenso não: todos os jobs dele param.
 *
 * @param {{ enviandoAntesDe: Date, triagemAntesDe: Date }} limites
 * @returns {Promise<string[]>}
 */
export async function tenantsComEmailPorManter({ enviandoAntesDe, triagemAntesDe }) {
  const linhas = await getAdminClient().$queryRaw`
    SELECT
      t.id::text
    FROM
      public.tenants t
    WHERE
      t.status <> ${TENANT_STATUS.SUSPENSO}
      AND (
        EXISTS (
          SELECT
            1
          FROM
            modulo_crm.crm_email e
          WHERE
            e.tenant_id = t.id
            AND (
              (
                e.estado = ${ESTADO_EMAIL_DO_LEAD.ENVIANDO}
                AND e.updated_at < ${enviandoAntesDe}
              )
              OR e.copia = ${ESTADO_COPIA.PENDENTE}
              OR (
                e.lead_id IS NULL
                AND e.created_at < ${triagemAntesDe}
              )
            )
        )
        OR EXISTS (
          SELECT
            1
          FROM
            modulo_crm.crm_email_anexo a
          WHERE
            a.tenant_id = t.id
            AND a.email_id IS NULL
        )
      )
  `;

  return linhas.map((linha) => linha.id);
}
