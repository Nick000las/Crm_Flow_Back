/**
 * @file ADAPTER: textos automáticos do bot (`modulo_atendimento.textos_automaticos`, 0085).
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * REPOSITORY: tudo passa por `getTenantClient` (RLS) e filtra `tenant_id`. Sem linha, quem
 * lê recebe `null` e trata os três textos como desligados.
 *
 * @typedef {{
 *   boasVindas: string, foraDoHorario: string, inatividade: string,
 *   inatividadeHoras: number | null,
 * }} TextosAutomaticos
 */

/**
 * @param {string} tenantId
 * @returns {Promise<(TextosAutomaticos & { atualizadoEm: Date | null }) | null>}
 */
export function lerTextosAutomaticos(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        boas_vindas AS "boasVindas",
        fora_do_horario AS "foraDoHorario",
        inatividade,
        inatividade_horas::int AS "inatividadeHoras",
        atualizado_em AS "atualizadoEm"
      FROM
        modulo_atendimento.textos_automaticos
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    return /** @type {any[]} */ (linhas)[0] ?? null;
  });
}

/**
 * Grava os três textos e as horas (upsert, substitui tudo).
 *
 * @param {string} tenantId
 * @param {TextosAutomaticos & { usuarioId: string }} dados
 */
export function gravarTextosAutomaticos(tenantId, dados) {
  const { boasVindas, foraDoHorario, inatividade, inatividadeHoras, usuarioId } = dados;

  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.textos_automaticos (
            tenant_id,
            boas_vindas,
            fora_do_horario,
            inatividade,
            inatividade_horas,
            atualizado_em,
            atualizado_por
          )
        VALUES
          (
            ${tenantId}::uuid,
            ${boasVindas},
            ${foraDoHorario},
            ${inatividade},
            ${inatividadeHoras}::smallint,
            CURRENT_TIMESTAMP,
            ${usuarioId}::uuid
          )
        ON CONFLICT (tenant_id) DO UPDATE
        SET
          boas_vindas = EXCLUDED.boas_vindas,
          fora_do_horario = EXCLUDED.fora_do_horario,
          inatividade = EXCLUDED.inatividade,
          inatividade_horas = EXCLUDED.inatividade_horas,
          atualizado_em = EXCLUDED.atualizado_em,
          atualizado_por = EXCLUDED.atualizado_por
      `,
  );
}
