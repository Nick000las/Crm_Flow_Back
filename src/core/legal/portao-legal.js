/**
 * @file Portão dos aceites legais (M2 da sprint de negócio): o que cada usuário ainda precisa
 * aceitar e o bloqueio das rotas até aceitar. Roda em toda rota autenticada
 * (`authenticateHook`), com cache curto.
 */
import { Prisma } from '@prisma/client';

import { cacheDel, lerComCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { AppError } from '#core/errors/app-error.js';
import { VERSOES_VIGENTES } from '#core/legal/documentos-legais.js';
import { DOCUMENTO_LEGAL, HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * Decisões do dono (11/12):
 * - a privacidade cada usuário aceita por si; os contratos (termos, DPA,
 *   termos de IA) um DONO aceita pelo tenant, e vale para todos;
 * - enquanto falta aceite, bloqueio total: 403 em toda rota autenticada,
 *   menos as de `ROTA_SEM_ACEITE_LEGAL` (sessão, logout e as do aceite);
 * - o OPERADOR fica bloqueado até um DONO aceitar os contratos;
 * - o MASTER é isento; bot, webhook e jobs não passam por aqui e seguem.
 *
 * Cache de 30 s: o aceite invalida na hora; uma versão que passa a valer
 * (publicada agora ou chegando a data) começa a bloquear em até 30 s.
 */

export const QUEM_ACEITA = Object.freeze({ DONO: 'dono', USUARIO: 'usuario' });

/** `config` da rota que responde mesmo com aceite pendente (lida em `authenticateHook`). */
export const ROTA_SEM_ACEITE_LEGAL = Object.freeze({ semAceiteLegal: true });

const TTL_CACHE_SEGUNDOS = 30;

/** @param {string} tenantId */
const chaveContratos = (tenantId) => `legal:contratos:${tenantId}`;

/** @param {string} userId */
const chavePrivacidade = (userId) => `legal:privacidade:${userId}`;

/**
 * Cada usuário aceita a privacidade por si; os outros tipos são contratos do tenant.
 *
 * @param {string} tipo
 */
export function aceitePorUsuario(tipo) {
  return tipo === DOCUMENTO_LEGAL.PRIVACIDADE;
}

/**
 * @typedef {object} DocumentoPendente
 * @property {string} documentoId
 * @property {string} tipo
 * @property {number} versao
 * @property {string} vigenteDesde  ISO 8601
 */

/**
 * O aceite (`a`) que vale para quem pede: o do usuário na privacidade, o do
 * tenant nos contratos.
 *
 * @param {boolean} porUsuario
 * @param {{ tenantId: string, userId: string }} quem
 */
export function filtroDoAceite(porUsuario, { tenantId, userId }) {
  return porUsuario
    ? Prisma.sql`a.usuario_id = ${userId}::uuid`
    : Prisma.sql`a.alvo_tenant_id = ${tenantId}::uuid`;
}

/**
 * Versões vigentes da privacidade (`porUsuario`) ou dos contratos sem o
 * aceite de quem pede.
 *
 * @param {string} chave
 * @param {boolean} porUsuario
 * @param {{ tenantId: string, userId: string }} quem
 * @returns {Promise<DocumentoPendente[]>}
 */
function buscarPendentes(chave, porUsuario, quem) {
  return lerComCache(chave, TTL_CACHE_SEGUNDOS, async () => {
    /** @type {Array<{ documentoId: string, tipo: string, versao: number, vigenteDesde: Date }>} */
    const linhas = await getAdminClient().$queryRaw`
      SELECT
        v.id::text AS "documentoId",
        v.tipo,
        v.versao,
        v.vigente_desde AS "vigenteDesde"
      FROM
        (${VERSOES_VIGENTES}) v
      WHERE
        (v.tipo = ${DOCUMENTO_LEGAL.PRIVACIDADE}) = ${porUsuario}
        AND NOT EXISTS (
          SELECT
            1
          FROM
            public.aceites_legais a
          WHERE
            a.documento_id = v.id
            AND ${filtroDoAceite(porUsuario, quem)}
        )
      ORDER BY
        v.tipo
    `;

    // Igual com e sem cache (o cache guarda JSON).
    return linhas.map((linha) => ({
      ...linha,
      vigenteDesde: new Date(linha.vigenteDesde).toISOString(),
    }));
  });
}

/**
 * O que falta, quem aceita cada item e se o usuário só espera o DONO.
 *
 * @param {{ role: string, contratos: DocumentoPendente[], privacidade: DocumentoPendente[] }} entrada
 */
export function avaliarPendencias({ role, contratos, privacidade }) {
  const dono = role === ROLES.DONO;

  return {
    pendentes: [
      ...contratos.map((documento) => ({
        ...documento,
        quemAceita: QUEM_ACEITA.DONO,
        podeAceitar: dono,
      })),
      ...privacidade.map((documento) => ({
        ...documento,
        quemAceita: QUEM_ACEITA.USUARIO,
        podeAceitar: true,
      })),
    ],
    aguardandoDono: !dono && contratos.length > 0,
  };
}

/**
 * As pendências do usuário do token (o MASTER não tem nenhuma). Vai no
 * `/auth/me`, em `GET /legal/pendencias` e no 403 do portão.
 *
 * @param {import('#core/types/module.js').TenantContext} contexto
 */
export async function pendenciasLegais({ tenantId, userId, role }) {
  if (role === ROLES.MASTER || !tenantId) {
    return { pendentes: [], aguardandoDono: false };
  }

  const quem = { tenantId, userId };
  // Em sequência, não em paralelo: são duas leituras do cache no caso comum.
  const contratos = await buscarPendentes(chaveContratos(tenantId), false, quem);
  const privacidade = await buscarPendentes(chavePrivacidade(userId), true, quem);

  return avaliarPendencias({ role, contratos, privacidade });
}

/**
 * O portão: 403 `ACEITE_LEGAL_PENDENTE` se falta aceite, com as pendências
 * em `details`.
 *
 * @param {import('#core/types/module.js').TenantContext} contexto
 */
export async function exigirAceitesLegais(contexto) {
  const pendencias = await pendenciasLegais(contexto);

  if (pendencias.pendentes.length === 0) {
    return;
  }

  throw new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.ACEITE_LEGAL_PENDENTE,
    message: pendencias.aguardandoDono
      ? 'Os termos da conta aguardam o aceite do dono'
      : 'Há documentos para aceitar antes de continuar',
    details: pendencias,
  });
}

/**
 * Chamado depois de cada aceite: o do contrato vale para todo o tenant, o
 * da privacidade só para o usuário.
 *
 * @param {{ tenantId: string, userId: string, tipo: string }} aceite
 */
export function invalidarPendenciasLegais({ tenantId, userId, tipo }) {
  return cacheDel(aceitePorUsuario(tipo) ? chavePrivacidade(userId) : chaveContratos(tenantId));
}
