/**
 * @file Repositório das pendências e auditoria de anonimização no núcleo.
 */
import { Prisma } from '@prisma/client';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { AUDITORIA_DA_ANONIMIZACAO } from './constants.js';

/**
 * REPOSITORY: `anonimizacao_pendente` (migration 0055) e a linha do
 * `audit_log` de cada módulo concluído.
 *
 * - Gravar a pendência é na transação de quem anonimizou (o CRM), pela RLS.
 * - Achar as vencidas cruza tenants: é job sem usuário, com o cliente admin,
 *   que só devolve ids. Reservar, concluir e registrar falha são pela RLS do
 *   tenant da pendência, sempre filtrando `tenant_id`.
 * - O tempo vem do banco (`CURRENT_TIMESTAMP`) ou do `agora` injetado em
 *   teste: `COALESCE(agora, CURRENT_TIMESTAMP)` em toda função.
 *
 * @typedef {Date | null | undefined} Agora
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Transacao
 * @typedef {{
 *   id: string, pessoaId: string, modulo: string, tentativas: number, avisada: boolean,
 * }} PendenciaReservada
 * @typedef {{
 *   id: string, pessoaId: string, modulo: string, tentativas: number,
 *   ultimoErro: string | null, proximaTentativaEm: Date, criadaEm: Date,
 * }} PendenciaVisivel
 */

/** @param {Agora} agora */
const momento = (agora) => agora ?? null;

/**
 * Uma pendência por pessoa × módulo, na transação recebida. A que já existe
 * (concluída ou não) fica como está.
 *
 * @param {Transacao} tx
 * @param {{ tenantId: string, pessoaIds: string[], modulos: string[] }} pendencias
 * @returns {Promise<number>} quantas entraram agora
 */
export function inserirPendencias(tx, { tenantId, pessoaIds, modulos }) {
  return tx.$executeRaw`
    INSERT INTO
      public.anonimizacao_pendente (tenant_id, pessoa_id, modulo)
    SELECT
      ${tenantId}::uuid,
      p.pessoa_id,
      m.modulo
    FROM
      unnest(${pessoaIds}::UUID[]) AS p (pessoa_id)
      CROSS JOIN unnest(${modulos}::VARCHAR[]) AS m (modulo)
    ON CONFLICT (tenant_id, pessoa_id, modulo) DO NOTHING
  `;
}

/**
 * Pendências vencidas e sem reserva viva, de todos os tenants, da mais
 * atrasada para a mais recente. Só ids: o resto é lido ao reservar, pela RLS.
 *
 * @param {{ agora: Agora, lote: number, tenantIds?: string[] }} consulta  `tenantIds`
 *   restringe a esses tenants; sem ele, todos
 * @returns {Promise<{ id: string, tenantId: string }[]>}
 */
export async function listarVencidas({ agora, lote, tenantIds }) {
  const filtro = tenantIds ?? null;
  const linhas = await getAdminClient().$queryRaw`
    SELECT
      id::text,
      tenant_id::text
    FROM
      public.anonimizacao_pendente
    WHERE
      concluida_em IS NULL
      AND (
        ${filtro}::UUID[] IS NULL
        OR tenant_id = ANY (${filtro}::UUID[])
      )
      AND proxima_tentativa_em <= COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
      AND (
        reservada_ate IS NULL
        OR reservada_ate <= COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
      )
    ORDER BY
      proxima_tentativa_em,
      id
    LIMIT
      ${lote}
  `;

  return linhas.map((linha) => ({ id: linha.id, tenantId: linha.tenant_id }));
}

/**
 * Reserva a pendência para esta instância: só uma ganha (o `UPDATE` reconfere
 * a condição depois de esperar a trava da outra). `null` se outra instância
 * pegou antes, se já foi concluída ou se deixou de estar vencida.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ agora: Agora, reservaSegundos: number }} opcoes
 * @returns {Promise<PendenciaReservada | null>}
 */
export function reservarPendencia(tenantId, id, { agora, reservaSegundos }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      UPDATE public.anonimizacao_pendente
      SET
        reservada_ate = COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP) + make_interval(secs => ${reservaSegundos}::int)
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND concluida_em IS NULL
        AND proxima_tentativa_em <= COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
        AND (
          reservada_ate IS NULL
          OR reservada_ate <= COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
        )
      RETURNING
        id::text,
        pessoa_id::text,
        modulo,
        tentativas,
        (avisada_em IS NOT NULL) AS avisada
    `;
    const linha = linhas[0];

    if (!linha) {
      return null;
    }

    return {
      id: linha.id,
      pessoaId: linha.pessoa_id,
      modulo: linha.modulo,
      tentativas: linha.tentativas,
      avisada: linha.avisada,
    };
  });
}

/**
 * Conclui a pendência e grava a linha do `audit_log` com as contagens, na
 * mesma transação. Só a chamada que concluiu grava a auditoria: concluir de
 * novo não muda nada e devolve `false`.
 *
 * @param {string} tenantId
 * @param {{ id: string, pessoaId: string, modulo: string, afetados: Record<string, number>, agora: Agora }} conclusao
 * @returns {Promise<boolean>}
 */
export function concluirPendencia(tenantId, { id, pessoaId, modulo, afetados, agora }) {
  return getTenantClient(tenantId, async (tx) => {
    const concluidas = await tx.$executeRaw`
      UPDATE public.anonimizacao_pendente
      SET
        concluida_em = COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP),
        reservada_ate = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND concluida_em IS NULL
    `;

    if (concluidas === 0) {
      return false;
    }

    const detalhes = JSON.stringify({ pendenciaId: id, afetados });

    await tx.$executeRaw`
      INSERT INTO
        audit_log (tenant_id, usuario_id, acao, entidade, entidade_id, detalhes)
      VALUES
        (${tenantId}::uuid, NULL, ${AUDITORIA_DA_ANONIMIZACAO.ACAO}, ${modulo}, ${pessoaId}::uuid, ${detalhes}::jsonb)
    `;

    return true;
  });
}

/**
 * Registra a falha: tentativas, código do erro, a próxima tentativa e solta
 * a reserva. Com `avisar`, marca `avisada_em` se ainda não estava marcado, e
 * devolve se esta chamada marcou (só ela manda o aviso).
 *
 * @param {string} tenantId
 * @param {{
 *   id: string, tentativas: number, ultimoErro: string, esperaSegundos: number,
 *   avisar: boolean, agora: Agora,
 * }} falha
 * @returns {Promise<{ registrada: boolean, avisarAgora: boolean }>}
 */
export function registrarFalhaDaPendencia(tenantId, falha) {
  const { id, tentativas, ultimoErro, esperaSegundos, avisar, agora } = falha;

  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      UPDATE public.anonimizacao_pendente p
      SET
        tentativas = ${tentativas}::int,
        ultimo_erro = ${ultimoErro},
        proxima_tentativa_em = COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP) + make_interval(secs => ${esperaSegundos}::int),
        reservada_ate = NULL,
        avisada_em = CASE
          WHEN ${avisar}::boolean
          AND p.avisada_em IS NULL THEN COALESCE(${momento(agora)}::timestamptz, CURRENT_TIMESTAMP)
          ELSE p.avisada_em
        END
      FROM
        (
          SELECT
            avisada_em
          FROM
            public.anonimizacao_pendente
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ${id}::uuid
          FOR UPDATE
        ) AS antes
      WHERE
        p.tenant_id = ${tenantId}::uuid
        AND p.id = ${id}::uuid
        AND p.concluida_em IS NULL
      RETURNING
        (
          ${avisar}::boolean
          AND antes.avisada_em IS NULL
        ) AS avisar_agora
    `;
    const linha = linhas[0];

    return { registrada: Boolean(linha), avisarAgora: Boolean(linha?.avisar_agora) };
  });
}

/**
 * Condição SQL "a pessoa não tem anonimização pendente em nenhum módulo",
 * para o módulo dono da pessoa usar no próprio SQL, na transação dele e pela
 * RLS (ex.: a purga da lixeira do CRM não apaga o lead enquanto um módulo não
 * concluiu: sem o lead, `ON DELETE SET NULL` soltaria o `lead_id` e o módulo
 * não acharia mais o que apagar).
 *
 * @param {string} tenantId
 * @param {Prisma.Sql} colunaDaPessoa  a coluna com o id da pessoa (texto fixo do chamador)
 * @returns {Prisma.Sql}
 */
export function condicaoSemPendencia(tenantId, colunaDaPessoa) {
  return Prisma.sql`NOT EXISTS (
    SELECT 1 FROM public.anonimizacao_pendente ap
    WHERE ap.tenant_id = ${tenantId}::uuid AND ap.pessoa_id = ${colunaDaPessoa}
      AND ap.concluida_em IS NULL
  )`;
}

/**
 * As pendências não concluídas do tenant, da mais antiga para a mais nova.
 *
 * @param {string} tenantId
 * @returns {Promise<PendenciaVisivel[]>}
 */
export async function listarPendentesDoTenant(tenantId) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        pessoa_id::text,
        modulo,
        tentativas,
        ultimo_erro,
        proxima_tentativa_em,
        criada_em
      FROM
        public.anonimizacao_pendente
      WHERE
        tenant_id = ${tenantId}::uuid
        AND concluida_em IS NULL
      ORDER BY
        criada_em,
        id
    `,
  );

  return linhas.map((linha) => ({
    id: linha.id,
    pessoaId: linha.pessoa_id,
    modulo: linha.modulo,
    tentativas: linha.tentativas,
    ultimoErro: linha.ultimo_erro,
    proximaTentativaEm: linha.proxima_tentativa_em,
    criadaEm: linha.criada_em,
  }));
}
