/**
 * @file Entrega os tokens de uma sessão recém-aberta. Refresh tokens vão somente em cookies
 * httpOnly distintos por área. Tenant e MASTER sobrevivem ao F5 sem sobrescrever a outra
 * sessão.
 */
import { dadosDaRequisicao, registrarAcesso } from '#core/acessos/acessos.js';
import { ESCOPO_ACESSO as ESCOPO, EVENTO_ACESSO as EVENTO } from '#core/acessos/constants.js';
import {
  LOGIN_MFA,
  LOGIN_RATE_LIMIT,
  PASSWORD_ACTIVATION,
  REFRESH_SESSION,
} from '#core/auth/constants.js';
import {
  signAccessToken,
  signLoginMfaToken,
  signPasswordActivationToken,
  signRefreshToken,
  verifyLoginMfaToken,
  verifyPasswordActivationToken,
  verifyRefreshToken,
} from '#core/auth/jwt.js';
import { AppError } from '#core/errors/app-error.js';
import { ajustesDaSessaoDeSuporte } from '#core/impersonacao/impersonacao.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  activatePasswordBodySchema,
  loginBodySchema,
  mfaDisableBodySchema,
  mfaVerifyBodySchema,
  passwordLoginBodySchema,
  refreshBodySchema,
  sessionQuerySchema,
  verifyCodeBodySchema,
} from '../schemas/login.schema.js';
import {
  exigirSenhaLiberada,
  registrarEmailNaoEncontrado,
  registrarFalhaDeSenha,
  zerarFalhasDeSenha,
} from '../services/limite-tentativas.service.js';
import {
  activatePassword as activatePasswordService,
  authenticateWithPassword,
  disableMfa as disableMfaService,
  enableMfa as enableMfaService,
  getSessionUser,
  getUserContext,
  getUserSettings as getUserSettingsService,
  identifyEmail,
  quemTentou,
  resendLoginMfaCode,
  verifyActivationCode as verifyActivationCodeService,
  verifyLoginMfaCode,
} from '../services/login.service.js';

/** Erros que são bloqueio, não credencial errada (M1 e S0-01). */
const CODIGOS_DE_BLOQUEIO = Object.freeze([
  ERROR_CODES.TENANT_SUSPENSO,
  ERROR_CODES.TENANT_CANCELADO,
  ERROR_CODES.RATE_LIMITED,
]);

/**
 * Grava no log de acessos (M4). Nunca lança (`registrarAcesso`).
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {{ evento: string, usuarioId?: string | null, tenantId?: string | null, escopo?: string, motivo?: string }} acesso
 */
function registrar(request, acesso) {
  return registrarAcesso({ ...dadosDaRequisicao(request), ...acesso });
}

/**
 * Falha de uma etapa do login: bloqueio (tenant, limite) ou a falha da etapa.
 * O usuário vem de `quem` (e-mail ou id), se existir.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {unknown} erro
 * @param {{ eventoDaFalha: string, quem: { email?: string, userId?: string } }} contexto
 */
async function registrarFalha(request, erro, { eventoDaFalha, quem }) {
  const motivo = erro instanceof AppError ? erro.code : 'INTERNAL_ERROR';

  await registrar(request, {
    evento: CODIGOS_DE_BLOQUEIO.includes(motivo) ? EVENTO.LOGIN_BLOQUEADO : eventoDaFalha,
    motivo,
    ...(await quemTentouSemFalhar(quem)),
  });
}

/**
 * Usuário e tenant para a linha do log. Falha na consulta não derruba o
 * login: a linha ainda vale (IP, motivo).
 *
 * @param {{ email?: string, userId?: string }} quem
 */
async function quemTentouSemFalhar(quem) {
  try {
    return await quemTentou(quem);
  } catch {
    return null;
  }
}

/** @param {{ role: string }} contexto */
const escopoDe = (contexto) => (contexto.role === ROLES.MASTER ? ESCOPO.ADMIN : ESCOPO.TENANT);

const ACTIVATION_COOKIE_NAME = 'activation_token';
const ACTIVATION_COOKIE_PATH = '/auth/activation';
const MFA_COOKIE_NAME = 'mfa_token';
const MFA_COOKIE_PATH = '/auth/mfa';

/**
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function verifyUserLoginEmail(request, response) {
  const { email } = loginBodySchema.parse(request.body);

  let result;

  try {
    result = await identifyEmail({
      email,
      emailConfig: request.server.config,
    });
  } catch (error) {
    if (!temCodigo(error, ERROR_CODES.AUTH_INVITE_NOT_FOUND)) {
      throw error;
    }

    // Só "não encontrado" conta: e-mail existente nunca é barrado aqui.
    const { total, erro } = await registrarEmailNaoEncontrado({ ip: request.ip });

    if (!erro) {
      throw error;
    }

    if (total === LOGIN_RATE_LIMIT.MAX_UNKNOWN_EMAILS_PER_IP + 1) {
      request.log.warn(
        { limite: 'identificacao-ip', falhas: total },
        'Login bloqueado por excesso de tentativas',
      );
    }

    throw erro;
  }

  return sendSuccess(response, result);
}

/**
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function loginWithPassword(request, response) {
  const body = passwordLoginBodySchema.parse(request.body);
  const tentativa = { email: body.email, ip: request.ip };

  let resultado;

  try {
    // Bloqueado: responde 429 sem nem consultar a senha.
    await exigirSenhaLiberada(tentativa);

    resultado = await authenticateWithPassword({
      ...body,
      emailConfig: request.server.config,
    });
  } catch (error) {
    if (temCodigo(error, ERROR_CODES.AUTH_INVALID_CREDENTIALS)) {
      await registrarFalhaComLog(request, tentativa);
    }

    await registrarFalha(request, error, {
      eventoDaFalha: EVENTO.LOGIN_FALHA,
      quem: { email: body.email },
    });

    throw error;
  }

  await zerarFalhasDeSenha(tentativa);

  if (resultado.mfaRequired) {
    await registrar(request, {
      evento: EVENTO.MFA_ENVIADO,
      ...(await quemTentouSemFalhar({ userId: resultado.userId })),
    });

    const mfaToken = signLoginMfaToken(request.server, resultado);

    response.setCookie(MFA_COOKIE_NAME, mfaToken, {
      httpOnly: true,
      secure: request.server.config.NODE_ENV === 'production',
      sameSite: 'lax',
      path: MFA_COOKIE_PATH,
      maxAge: LOGIN_MFA.TOKEN_EXPIRATION_SECONDS,
    });

    return sendSuccess(response, { nextStep: 'mfaCode' });
  }

  return sendAuthTokens(request, response, resultado);
}

/**
 * Conta a senha errada e registra no log quando um limite acaba de ser
 * atingido — só contagens, nunca o e-mail.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {{ email: string, ip: string }} tentativa
 */
async function registrarFalhaComLog(request, tentativa) {
  const falha = await registrarFalhaDeSenha(tentativa);

  if (!falha.bloqueouEmailIp && !falha.bloqueouIp) {
    return;
  }

  request.log.warn(
    {
      limite: falha.bloqueouIp ? 'senha-ip' : 'senha-email-ip',
      falhasEmailIp: falha.falhasEmailIp,
      falhasIp: falha.falhasIp,
    },
    'Login bloqueado por excesso de tentativas',
  );
}

/**
 * @param {unknown} error
 * @param {string} code
 */
function temCodigo(error, code) {
  return error instanceof AppError && error.code === code;
}

/**
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function verifyActivationCode(request, response) {
  const { email, verificationCode } = verifyCodeBodySchema.parse(request.body);

  const activationContext = await verifyActivationCodeService({
    email,
    verificationCode,
  });
  const activationToken = signPasswordActivationToken(request.server, activationContext);

  response.setCookie(ACTIVATION_COOKIE_NAME, activationToken, {
    httpOnly: true,
    secure: request.server.config.NODE_ENV === 'production',
    sameSite: 'lax',
    path: ACTIVATION_COOKIE_PATH,
    maxAge: PASSWORD_ACTIVATION.TOKEN_EXPIRATION_SECONDS,
  });

  return sendSuccess(response, { nextStep: 'createPassword' });
}

/**
 * Consome o cookie pendente que `loginWithPassword` seta quando MFA está
 * ativo — nada de e-mail no body, o token já prova que a senha foi
 * validada antes; ele carrega userId/mfaCodeId.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function verifyMfaCode(request, response) {
  const { verificationCode } = mfaVerifyBodySchema.parse(request.body);
  const mfaToken = request.cookies[MFA_COOKIE_NAME];

  if (!mfaToken) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTH_INVALID_MFA_TOKEN,
      message: 'Sessão de verificação inválida ou expirada',
    });
  }

  let payload;

  try {
    payload = verifyLoginMfaToken(request.server, mfaToken);
  } catch {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTH_INVALID_MFA_TOKEN,
      message: 'Sessão de verificação inválida ou expirada',
    });
  }

  let tenantContext;

  try {
    tenantContext = await verifyLoginMfaCode({
      ...payload,
      verificationCode,
    });
  } catch (error) {
    await registrarFalha(request, error, {
      eventoDaFalha: EVENTO.MFA_FALHA,
      quem: { userId: payload.userId },
    });

    throw error;
  }

  response.clearCookie(MFA_COOKIE_NAME, { path: MFA_COOKIE_PATH });

  return sendAuthTokens(request, response, tenantContext);
}

/**
 * Reenvia um novo código MFA por e-mail a partir do cookie `mfa_token` ativo,
 * atualizando o cookie com o novo `mfaCodeId`.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function resendMfaCode(request, response) {
  const mfaToken = request.cookies[MFA_COOKIE_NAME];

  if (!mfaToken) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTH_INVALID_MFA_TOKEN,
      message: 'Sessão de verificação inválida ou expirada',
    });
  }

  let payload;

  try {
    payload = verifyLoginMfaToken(request.server, mfaToken);
  } catch {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTH_INVALID_MFA_TOKEN,
      message: 'Sessão de verificação inválida ou expirada',
    });
  }

  const resultado = await resendLoginMfaCode({
    userId: payload.userId,
    emailConfig: request.server.config,
  });
  const novoToken = signLoginMfaToken(request.server, resultado);

  response.setCookie(MFA_COOKIE_NAME, novoToken, {
    httpOnly: true,
    secure: request.server.config.NODE_ENV === 'production',
    sameSite: 'lax',
    path: MFA_COOKIE_PATH,
    maxAge: LOGIN_MFA.TOKEN_EXPIRATION_SECONDS,
  });

  return sendSuccess(response, { resent: true });
}

/**
 * Liga MFA — usuário já autenticado (authenticateHook), sem fricção extra:
 * aumentar segurança não exige confirmação, diferente de desligar.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function enableMfa(request, response) {
  const data = await enableMfaService({ userId: request.tenantContext.userId });

  return sendSuccess(response, data);
}

/**
 * Desliga MFA — exige senha no body: só quem prova ser dono da conta pode
 * reduzir a proteção, não só quem tem um access token roubado.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function disableMfa(request, response) {
  const { senha } = mfaDisableBodySchema.parse(request.body);
  const data = await disableMfaService({
    userId: request.tenantContext.userId,
    senha,
  });

  return sendSuccess(response, data);
}

/**
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function activatePassword(request, response) {
  const { senha } = activatePasswordBodySchema.parse(request.body);
  const activationToken = request.cookies[ACTIVATION_COOKIE_NAME];

  if (!activationToken) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTH_INVALID_ACTIVATION_TOKEN,
      message: 'Token de ativação inválido ou expirado',
    });
  }

  let payload;

  try {
    payload = verifyPasswordActivationToken(request.server, activationToken);
  } catch {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTH_INVALID_ACTIVATION_TOKEN,
      message: 'Token de ativação inválido ou expirado',
    });
  }

  const tenantContext = await activatePasswordService({
    ...payload,
    senha,
  });

  response.clearCookie(ACTIVATION_COOKIE_NAME, {
    path: ACTIVATION_COOKIE_PATH,
  });

  return sendAuthTokens(request, response, tenantContext);
}

/**
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function refreshAccessToken(request, response) {
  const { refreshToken: refreshDoCorpo, scope } = refreshBodySchema.parse(request.body ?? {});
  // Corpo antes do cookie: a sessão master manda o token no corpo e não pode
  // herdar o cookie de uma sessão de tenant aberta no mesmo navegador.
  const refreshToken = refreshDoCorpo ?? request.cookies[refreshCookieName(scope)];
  const veioDoCookie = refreshDoCorpo === undefined;

  let payload;

  try {
    if (!refreshToken) {
      throw new Error('Sem refresh token');
    }

    payload = verifyRefreshToken(request.server, refreshToken);
  } catch {
    // Cookie vencido ou adulterado não deve ficar sendo reenviado.
    if (veioDoCookie) {
      clearRefreshCookie(response, scope);
    }

    await registrar(request, {
      evento: EVENTO.REFRESH_FALHA,
      motivo: ERROR_CODES.AUTH_INVALID_REFRESH_TOKEN,
    });

    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTH_INVALID_REFRESH_TOKEN,
      message: 'Refresh token inválido ou expirado',
    });
  }

  let tenantContext;

  try {
    tenantContext = await getUserContext({
      userId: payload.userId,
    });
  } catch (error) {
    await registrarFalha(request, error, {
      eventoDaFalha: EVENTO.REFRESH_FALHA,
      quem: { userId: payload.userId },
    });

    throw error;
  }

  await registrar(request, {
    evento: EVENTO.REFRESH,
    usuarioId: tenantContext.userId,
    tenantId: tenantContext.tenantId,
    escopo: escopoDe(tenantContext),
  });

  if (veioDoCookie) {
    assertSessionScope(tenantContext, scope);
    setRefreshCookie(request, response, refreshToken, scope);
  }

  return sendSuccess(response, {
    accessToken: signAccessToken(request.server, tenantContext),
  });
}

/**
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function getAuthenticatedUser(request, response) {
  return sendSuccess(response, { user: await getSessionUser(request.tenantContext) });
}

/** Restaura a sessão pelo cookie ou consulta o usuário do access token. */
export async function getCurrentSession(request, response) {
  return respondWithSession(request, response);
}

/** Bootstrap: ausência de login é estado normal, não uma falha de requisição. */
export async function restoreCurrentSession(request, response) {
  try {
    return await respondWithSession(request, response, { restore: true });
  } catch (error) {
    if (!(error instanceof AppError) || error.statusCode !== HTTP_STATUS.UNAUTHORIZED) {
      throw error;
    }

    const { scope } = sessionQuerySchema.parse(request.query);

    clearRefreshCookie(response, scope);

    return sendSuccess(response, { accessToken: null, user: null });
  }
}

async function respondWithSession(request, response, { restore = false } = {}) {
  const { scope } = sessionQuerySchema.parse(request.query);

  response.header('Cache-Control', 'no-store');

  let context = request.tenantContext;

  // Sessão de suporte (M4): o token já foi conferido no hook e não se
  // renova aqui (vale até o fim da sessão aprovada); o "Suporte Matiz" é
  // inativo, então o usuário não sai do banco.
  if (context?.impersonacao) {
    return sendSuccess(response, {
      accessToken: request.headers.authorization?.replace(/^Bearer\s+/i, '') ?? null,
      user: { ...(await getSessionUser(context)), ...ajustesDaSessaoDeSuporte() },
    });
  }

  if (!context) {
    const token = request.cookies[refreshCookieName(scope)];

    if (!token) {
      if (restore) {
        return sendSuccess(response, { accessToken: null, user: null });
      }

      throw invalidSessionError();
    }

    let payload;

    try {
      payload = verifyRefreshToken(request.server, token);
    } catch {
      clearRefreshCookie(response, scope);

      throw invalidSessionError();
    }

    context = await getUserContext({ userId: payload.userId });
    assertSessionScope(context, scope);

    // Sessão restaurada pelo cookie (F5): é um refresh (M4).
    await registrar(request, {
      evento: EVENTO.REFRESH,
      usuarioId: context.userId,
      tenantId: context.tenantId,
      escopo: scope,
    });

    if (restore) {
      setRefreshCookie(request, response, token, scope);
    }
  } else {
    // Revalida usuário ativo e papel no banco, sem confiar em permissões antigas.
    context = await getUserContext({ userId: context.userId });
  }

  assertSessionScope(context, scope);

  const [sessionUser, settings] = await Promise.all([
    context.tenantId
      ? getSessionUser(context)
      : { ...context, modulosAtivos: [], featuresAtivas: [], tenantStatus: null },
    getUserSettingsService({ userId: context.userId }),
  ]);

  return sendSuccess(response, {
    accessToken: signAccessToken(request.server, context),
    user: { ...sessionUser, ...settings },
  });
}

function invalidSessionError() {
  return new AppError({
    statusCode: HTTP_STATUS.UNAUTHORIZED,
    code: ERROR_CODES.AUTH_INVALID_REFRESH_TOKEN,
    message: 'Sessão inválida ou expirada',
  });
}

function assertSessionScope(context, scope) {
  if (scope === 'admin' ? context.role !== ROLES.MASTER : !context.tenantId) {
    throw invalidSessionError();
  }
}

/**
 * Consulta as configurações atuais da conta no banco, incluindo MFA.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function getUserSettings(request, response) {
  if (request.tenantContext.impersonacao) {
    return sendSuccess(response, ajustesDaSessaoDeSuporte());
  }

  const data = await getUserSettingsService({
    userId: request.tenantContext.userId,
  });

  return sendSuccess(response, data);
}

/**
 * Descarta o cookie da área autenticada, preservando a outra sessão.
 * Access tokens já emitidos continuam válidos até sua expiração.
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function logout(request, response) {
  // A sessão de suporte não tem cookie: sair não mexe nas sessões do navegador.
  if (request.tenantContext.impersonacao) {
    return sendSuccess(response, {});
  }

  const scope =
    request.body?.scope ?? (request.tenantContext.role === ROLES.MASTER ? 'admin' : 'tenant');

  sessionQuerySchema.parse({ scope });
  assertSessionScope(request.tenantContext, scope);
  clearRefreshCookie(response, scope);

  await registrar(request, {
    evento: EVENTO.LOGOUT,
    usuarioId: request.tenantContext.userId,
    tenantId: request.tenantContext.tenantId,
    escopo: scope,
  });

  return sendSuccess(response, {});
}

/**
 * Entrega os tokens de uma sessão recém-aberta.
 *
 * Refresh tokens vão somente em cookies httpOnly distintos por área.
 * Tenant e MASTER sobrevivem ao F5 sem sobrescrever a outra sessão.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 * @param {import('#core/types/module.js').TenantContext} tenantContext
 */
async function sendAuthTokens(request, response, tenantContext) {
  const { accessToken, refreshToken } = createAuthTokens(request.server, tenantContext);
  const scope = request.body?.scope ?? (tenantContext.role === ROLES.MASTER ? 'admin' : 'tenant');

  assertSessionScope(tenantContext, scope);
  setRefreshCookie(request, response, refreshToken, scope);

  // Toda entrada (senha, MFA, ativação) passa aqui: um registro só (M4).
  await registrar(request, {
    evento: EVENTO.LOGIN_SUCESSO,
    usuarioId: tenantContext.userId,
    tenantId: tenantContext.tenantId,
    escopo: scope,
  });

  return sendSuccess(response, { accessToken });
}

function refreshCookieName(scope) {
  return scope === 'admin' ? REFRESH_SESSION.ADMIN_COOKIE_NAME : REFRESH_SESSION.COOKIE_NAME;
}

function setRefreshCookie(request, response, refreshToken, scope) {
  response.setCookie(refreshCookieName(scope), refreshToken, {
    httpOnly: true,
    secure: request.server.config.NODE_ENV === 'production',
    sameSite: 'lax',
    path: REFRESH_SESSION.COOKIE_PATH,
    maxAge: REFRESH_SESSION.TOKEN_EXPIRATION_SECONDS,
  });

  // Remove o cookie antigo para não haver dois tokens com o mesmo nome.
  response.clearCookie(refreshCookieName(scope), { path: REFRESH_SESSION.LEGACY_COOKIE_PATH });
}

/** @param {import('fastify').FastifyReply} response */
function clearRefreshCookie(response, scope = 'tenant') {
  for (const path of [REFRESH_SESSION.COOKIE_PATH, REFRESH_SESSION.LEGACY_COOKIE_PATH]) {
    response.clearCookie(refreshCookieName(scope), { path });
  }
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {import('#core/types/module.js').TenantContext} tenantContext
 */
function createAuthTokens(app, tenantContext) {
  return {
    accessToken: signAccessToken(app, tenantContext),
    refreshToken: signRefreshToken(app, tenantContext.userId),
  };
}
