/**
 * @file Log de acessos da plataforma (M4 da sprint de negócio): login, falha, bloqueio, MFA,
 * refresh, logout e início de impersonação, com IP e dispositivo. Só o MASTER lê; guardado
 * por 6 meses.
 */
import { Prisma } from '@prisma/client';

import { getAdminClient } from '#core/db/tenantClient.js';

import { LIMITES_ACESSO } from './constants.js';

/**
 * Decisões do dono (11/12): tudo o que o mercado registra (login, falha,
 * MFA, refresh, logout, bloqueio), com IP e dispositivo; só o MASTER vê;
 * 6 meses. Nunca guarda senha, código nem o e-mail digitado: a falha com
 * e-mail inexistente fica sem usuário.
 *
 * Gravar nunca derruba quem chama: o login segue e o erro vai para o log.
 */

/**
 * IP (já resolvido pelo `TRUST_PROXY`) e user-agent da requisição, no
 * tamanho das colunas.
 *
 * @param {{ ip?: string, headers: Record<string, unknown> }} req
 */
export function dadosDaRequisicao(req) {
  const agente = req.headers['user-agent'];

  return {
    ip: req.ip?.slice(0, LIMITES_ACESSO.IP_MAX) ?? null,
    dispositivo: typeof agente === 'string' ? agente.slice(0, LIMITES_ACESSO.DISPOSITIVO_MAX) : null,
  };
}

/**
 * @typedef {object} Acesso
 * @property {string} evento  um de `EVENTO_ACESSO`
 * @property {string | null} [tenantId]
 * @property {string | null} [usuarioId]
 * @property {string | null} [escopo]
 * @property {string | null} [motivo]  código do erro na falha ou no bloqueio
 * @property {string | null} [ip]
 * @property {string | null} [dispositivo]
 * @property {string | null} [impersonacaoId]
 */

/**
 * @param {Acesso} acesso
 * @returns {Promise<void>}
 */
export async function registrarAcesso(acesso) {
  try {
    await getAdminClient().$executeRaw`
      INSERT INTO
        public.log_acessos (
          alvo_tenant_id,
          usuario_id,
          evento,
          escopo,
          motivo,
          ip,
          dispositivo,
          impersonacao_id
        )
      VALUES
        (
          ${acesso.tenantId ?? null}::uuid,
          ${acesso.usuarioId ?? null}::uuid,
          ${acesso.evento},
          ${acesso.escopo ?? null},
          ${acesso.motivo?.slice(0, LIMITES_ACESSO.MOTIVO_MAX) ?? null},
          ${acesso.ip ?? null},
          ${acesso.dispositivo ?? null},
          ${acesso.impersonacaoId ?? null}::uuid
        )
    `;
  } catch (erro) {
    console.error('[acessos] não gravou o acesso:', acesso.evento, /** @type {Error} */ (erro).message);
  }
}

/**
 * Consulta do MASTER, das mais recentes para as mais antigas.
 *
 * @param {{
 *   tenantId?: string, usuarioId?: string, evento?: string, de?: Date, ate?: Date,
 *   pagina: number, tamanho: number,
 * }} filtro
 */
export async function listarAcessos({ tenantId, usuarioId, evento, de, ate, pagina, tamanho }) {
  const condicoes = [
    tenantId && Prisma.sql`alvo_tenant_id = ${tenantId}::uuid`,
    usuarioId && Prisma.sql`usuario_id = ${usuarioId}::uuid`,
    evento && Prisma.sql`evento = ${evento}`,
    de && Prisma.sql`criado_em >= ${de}`,
    ate && Prisma.sql`criado_em < ${ate}`,
  ].filter(Boolean);
  const onde = condicoes.length > 0 ? Prisma.sql`WHERE ${Prisma.join(condicoes, ' AND ')}` : Prisma.empty;
  const prisma = getAdminClient();
  const [itens, [{ total }]] = await Promise.all([
    prisma.$queryRaw`
      SELECT
        id::text,
        alvo_tenant_id::text,
        usuario_id::text,
        evento,
        escopo,
        motivo,
        ip,
        dispositivo,
        impersonacao_id::text,
        criado_em
      FROM
        public.log_acessos ${onde}
      ORDER BY
        criado_em DESC
      LIMIT
        ${tamanho}
      OFFSET
        ${(pagina - 1) * tamanho}
    `,
    prisma.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        public.log_acessos ${onde}
    `,
  ]);

  return {
    itens: itens.map((linha) => ({
      id: linha.id,
      tenantId: linha.alvo_tenant_id,
      usuarioId: linha.usuario_id,
      evento: linha.evento,
      escopo: linha.escopo,
      motivo: linha.motivo,
      ip: linha.ip,
      dispositivo: linha.dispositivo,
      impersonacaoId: linha.impersonacao_id,
      criadoEm: linha.criado_em.toISOString(),
    })),
    total,
    pagina,
    tamanho,
  };
}

/**
 * Apaga o que passou de 6 meses. Roda de hora em hora no `crm.worker`
 * (idempotente: a segunda rodada não acha nada).
 *
 * @returns {Promise<number>} quantas linhas saíram
 */
export function purgarAcessosAntigos() {
  return getAdminClient().$executeRaw`
    DELETE FROM public.log_acessos
    WHERE
      criado_em < now() - make_interval(months => ${LIMITES_ACESSO.RETENCAO_MESES}::int)
  `;
}
