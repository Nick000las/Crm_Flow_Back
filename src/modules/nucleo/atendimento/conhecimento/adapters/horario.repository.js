/**
 * @file ADAPTER: horário semanal e feriados do atendimento (`horario_atendimento` e `feriados`, migration 0099).
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * Tudo passa por `getTenantClient` (RLS) e filtra `tenant_id`. O fuso não é daqui: é o do
 * tenant (`tenants.fuso_horario`, D-C11-5). Quem grava invalida o cache do contexto depois.
 *
 * @typedef {{ dia: number, inicio: string, fim: string }} IntervaloGravado
 * @typedef {{ id: string, data: string, nome: string, repetir: boolean }} FeriadoGravado
 * @typedef {{ intervalos: IntervaloGravado[], feriados: FeriadoGravado[], atualizadoEm: string | null }} HorarioGravado
 */

/** @param {import('@prisma/client').Prisma.TransactionClient} tx @param {string} tenantId */
const lerIntervalos = async (tx, tenantId) =>
  /** @type {IntervaloGravado[]} */ (
    await tx.$queryRaw`
      SELECT
        dia::int AS dia,
        left(inicio::text, 5) AS inicio,
        left(fim::text, 5) AS fim
      FROM
        modulo_atendimento.horario_atendimento
      WHERE
        tenant_id = ${tenantId}::uuid
      ORDER BY
        dia,
        inicio
    `
  );

/** @param {import('@prisma/client').Prisma.TransactionClient} tx @param {string} tenantId */
const lerFeriados = async (tx, tenantId) =>
  /** @type {FeriadoGravado[]} */ (
    await tx.$queryRaw`
      SELECT
        id::text,
        to_char(data, 'YYYY-MM-DD') AS data,
        nome,
        repetir
      FROM
        modulo_atendimento.feriados
      WHERE
        tenant_id = ${tenantId}::uuid
      ORDER BY
        data,
        id
    `
  );

/**
 * @param {string} tenantId
 * @returns {Promise<HorarioGravado>}
 */
export function lerHorarioGravado(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [intervalos, feriados] = [
      await lerIntervalos(tx, tenantId),
      await lerFeriados(tx, tenantId),
    ];
    const marca = await tx.$queryRaw`
      SELECT
        to_char(MAX(atualizado), 'YYYY-MM-DD"T"HH24:MI:SS.US') AS atualizado_em
      FROM
        (
          SELECT
            updated_at AS atualizado
          FROM
            modulo_atendimento.horario_atendimento
          WHERE
            tenant_id = ${tenantId}::uuid
          UNION ALL
          SELECT
            updated_at
          FROM
            modulo_atendimento.feriados
          WHERE
            tenant_id = ${tenantId}::uuid
        ) fontes
    `;

    return {
      intervalos,
      feriados,
      atualizadoEm: /** @type {string | null} */ (marca[0]?.atualizado_em ?? null),
    };
  });
}

/**
 * Troca o horário semanal inteiro, numa transação.
 *
 * @param {string} tenantId
 * @param {IntervaloGravado[]} intervalos
 * @returns {Promise<void>}
 */
export function substituirHorarioSemanal(tenantId, intervalos) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      DELETE FROM modulo_atendimento.horario_atendimento
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    for (const { dia, inicio, fim } of intervalos) {
      await tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.horario_atendimento (tenant_id, dia, inicio, fim)
        VALUES
          (${tenantId}::uuid, ${dia}::smallint, ${inicio}::time, ${fim}::time)
      `;
    }
  });
}

/**
 * Troca a lista de feriados inteira, numa transação.
 *
 * @param {string} tenantId
 * @param {{ data: string, nome: string, repetir: boolean }[]} feriados
 * @returns {Promise<void>}
 */
export function substituirFeriados(tenantId, feriados) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      DELETE FROM modulo_atendimento.feriados
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    for (const { data, nome, repetir } of feriados) {
      await tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.feriados (tenant_id, data, nome, repetir)
        VALUES
          (${tenantId}::uuid, ${data}::date, ${nome}, ${repetir})
      `;
    }
  });
}

/**
 * @param {string} tenantId
 * @returns {Promise<string | null>}  fuso IANA do tenant
 */
export async function lerFusoDoTenant(tenantId) {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { fusoHorario: true },
  });

  return tenant?.fusoHorario ?? null;
}
