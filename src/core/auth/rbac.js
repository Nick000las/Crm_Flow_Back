/**
 * @file RBAC governa ação humana direta (Bloco 8.1) — diferente do Human-in-the-Loop (Bloco
 * 6.2).
 */
import { AppError } from '#core/errors/app-error.js';
import { MODO_IMPERSONACAO } from '#core/impersonacao/constants.js';
import { conferirSessao } from '#core/impersonacao/impersonacao.js';
import { bloqueioNaSessao, erroDeModuloNegado } from '#core/impersonacao/regras.js';
import { exigirAceitesLegais, ROTA_SEM_ACEITE_LEGAL } from '#core/legal/portao-legal.js';
import { CHAVE_JANELA_DE_EXPORTACAO } from '#core/tenant/status-acesso.js';
import { ROLES_VALIDOS } from '#core/types/module.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { sendError } from '#shared/http/response.js';

/**
 * @typedef {import('#core/types/module.js').TenantContext} TenantContext
 * @typedef {import('#core/types/module.js').Role} Role
 */

const CHAVE_SEM_ACEITE_LEGAL = Object.keys(ROTA_SEM_ACEITE_LEGAL)[0];

/**
 * Confere o access token e, depois, os aceites legais (M2): com documento
 * vigente sem aceite, 403 `ACEITE_LEGAL_PENDENTE` em toda rota autenticada,
 * menos as marcadas com `config: ROTA_SEM_ACEITE_LEGAL` (sessão, logout e
 * as do aceite). O MASTER é isento (`portao-legal.js`).
 *
 * Token de impersonação (M4): a sessão é conferida a cada requisição (401
 * `IMPERSONACAO_ENCERRADA` se revogada, encerrada, expirada ou com o tenant
 * bloqueado), o modo e os bloqueios valem pela `config` da rota (403), e o
 * portão legal não se aplica: o suporte nunca aceita termos pelo cliente.
 *
 * @param {import('fastify').FastifyRequest} req
 * @param {import('fastify').FastifyReply} reply
 */
export async function authenticateHook(req, reply) {
  let payload;

  try {
    payload = await req.accessJwtVerify();

    if (!isTenantContext(payload)) {
      throw new Error('Payload JWT inválido');
    }

    req.tenantContext = {
      tenantId: payload.tenantId,
      userId: payload.userId,
      role: payload.role,
    };
  } catch {
    return sendError(reply, {
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTH_TOKEN_INVALID,
      message: 'Token inválido ou expirado',
    });
  }

  if (payload.impersonacao) {
    return aplicarSessaoDeSuporte(req, payload.impersonacao);
  }

  // Janela de exportação (M5): o tenant está cancelado; só as rotas marcadas
  // passam, e o portão legal não se aplica (baixar os próprios dados).
  if (payload.janelaExportacao) {
    req.tenantContext.janelaExportacao = payload.janelaExportacao;

    // Passado o fim (token emitido no último minuto da janela), nada passa.
    // Data ilegível conta como encerrada (falha fechada).
    const encerrada = !(Date.parse(payload.janelaExportacao.ate) > Date.now());

    if (encerrada || !req.routeOptions.config?.[CHAVE_JANELA_DE_EXPORTACAO]) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.TENANT_CANCELADO,
        message: 'Esta conta foi cancelada: só a exportação dos dados está disponível',
      });
    }

    return;
  }

  if (!req.routeOptions.config?.[CHAVE_SEM_ACEITE_LEGAL]) {
    await exigirAceitesLegais(req.tenantContext);
  }
}

/** @type {Record<string, string>} */
const MENSAGEM_DO_BLOQUEIO = Object.freeze({
  [ERROR_CODES.IMPERSONACAO_SOMENTE_LEITURA]: 'Esta sessão de suporte é só de leitura',
});

/**
 * @param {import('fastify').FastifyRequest} req
 * @param {{ id: string, modo: string, masterId: string }} sessao
 */
async function aplicarSessaoDeSuporte(req, { id, modo, masterId }) {
  const { expiraEm, modulosSensiveis } = await conferirSessao({
    id,
    tenantId: req.tenantContext.tenantId,
  });

  req.tenantContext.impersonacao = { id, modo, masterId, expiraEm, modulosSensiveis };

  const codigo = bloqueioNaSessao({
    modo,
    metodo: req.method,
    config: req.routeOptions.config,
    modulosSensiveis,
  });

  if (codigo === ERROR_CODES.IMPERSONACAO_MODULO_NEGADO) {
    throw erroDeModuloNegado();
  }

  if (codigo) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: codigo,
      message: MENSAGEM_DO_BLOQUEIO[codigo] ?? 'O suporte não pode fazer esta ação',
    });
  }
}

/** @param {unknown} sessao */
function isSessaoDeSuporte(sessao) {
  const valor = /** @type {Record<string, unknown>} */ (sessao);

  return (
    typeof valor?.id === 'string' &&
    typeof valor.masterId === 'string' &&
    Object.values(MODO_IMPERSONACAO).includes(/** @type {string} */ (valor.modo))
  );
}

/** @param {unknown} payload */
function isTenantContext(payload) {
  if (!payload || typeof payload !== 'object') {
    return false;
  }

  const value = /** @type {Partial<TenantContext>} */ (payload);

  // Sessão de suporte (M4): sempre num tenant, com o papel DONO.
  if (value.impersonacao !== undefined) {
    return (
      isSessaoDeSuporte(value.impersonacao) &&
      typeof value.tenantId === 'string' &&
      typeof value.userId === 'string' &&
      value.role === 'DONO'
    );
  }

  // Janela de exportação (M5): só o DONO, num tenant, com o fim da janela.
  if (value.janelaExportacao !== undefined) {
    return (
      typeof value.janelaExportacao?.ate === 'string' &&
      typeof value.tenantId === 'string' &&
      typeof value.userId === 'string' &&
      value.role === 'DONO'
    );
  }

  return (
    (typeof value.tenantId === 'string' || (value.tenantId === null && value.role === 'MASTER')) &&
    typeof value.userId === 'string' &&
    // Sem `BOT`: o usuário técnico do Assistente nunca tem JWT válido.
    ROLES_VALIDOS.includes(value.role ?? '')
  );
}

/**
 * RBAC governa ação humana direta (Bloco 8.1) — diferente do Human-in-the-Loop (Bloco 6.2).
 * @param {Role[]} allowedRoles
 */
export function requireRole(allowedRoles) {
  /**
   * @param {import('fastify').FastifyRequest} req
   * @param {import('fastify').FastifyReply} reply
   */
  return async (req, reply) => {
    const ctx = req.tenantContext;

    if (!ctx || !allowedRoles.includes(ctx.role)) {
      return sendError(reply, {
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
        message: 'Permissão insuficiente para esta ação',
      });
    }
  };
}
