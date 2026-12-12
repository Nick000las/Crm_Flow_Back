/**
 * @file Dados de conta pra tela de configurações — não é `getUserContext` (aquele monta o
 * `TenantContext` que vai dentro do JWT); este devolve o que a UI precisa renderizar e nunca o
 * `senhaHash`.
 */
import { randomInt } from 'node:crypto';

import bcrypt from 'bcryptjs';

import { LOGIN_MFA, PASSWORD_ACTIVATION, PASSWORD_POLICY } from '#core/auth/constants.js';
import { sendLoginMfaCode, sendPasswordActivationCode } from '#core/email/smtp.js';
import { AppError } from '#core/errors/app-error.js';
import { pendenciasLegais } from '#core/legal/portao-legal.js';
import { resumoOnboarding } from '#core/onboarding/onboarding.js';
import { listarFeaturesAtivas } from '#core/tenant/feature-flags.js';
import { listarModulosAtivos } from '#core/tenant/module-access.js';
import {
  claimsDoAcesso,
  exigirAcessoDoUsuario,
  statusDoTenant,
} from '#core/tenant/status-acesso.js';
import { ROLES_VALIDOS } from '#core/types/module.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  getLatestCodigoVerificacao,
  getUserById,
  getUserEmailAndPassword,
  incrementCodigoVerificacaoAttempts,
  invalidateCodigoVerificacao,
  runInTransaction,
  setMfaAtivo,
} from '../repositories/login.repository.js';

/**
 * @param {{ email: string, emailConfig: Parameters<typeof sendPasswordActivationCode>[0] }} input
 */
export async function identifyEmail({ email, emailConfig }) {
  const usuario = await getUserEmailAndPassword({ email });

  if (!usuario || !usuario.ativo || !ROLES_VALIDOS.includes(usuario.role)) {
    throw unauthorizedError(
      ERROR_CODES.AUTH_INVITE_NOT_FOUND,
      'Convite não encontrado para este e-mail',
    );
  }

  if (usuario.senhaHash) {
    return { nextStep: 'password' };
  }

  // Convite de tenant bloqueado não recebe código (M1). Quem já tem senha só
  // descobre o status depois de acertá-la.
  exigirAcessoDoUsuario(usuario);

  const now = new Date();
  const code = String(
    randomInt(PASSWORD_ACTIVATION.CODE_MIN_VALUE, PASSWORD_ACTIVATION.CODE_MAX_VALUE_EXCLUSIVE),
  );

  const codigoHash = await bcrypt.hash(code, PASSWORD_ACTIVATION.CODE_HASH_ROUNDS);

  const codigoCriado = await runInTransaction(async (repository) => {
    await repository.invalidateUnusedCodigosVerificacao({
      usuarioId: usuario.id,
      proposito: 'ativacao_senha',
      usadoEm: now,
    });

    return repository.createCodigoVerificacao({
      usuarioId: usuario.id,
      tenantId: usuario.tenantId,
      proposito: 'ativacao_senha',
      codigoHash,
      expiraEm: new Date(now.getTime() + PASSWORD_ACTIVATION.EXPIRATION_MS),
    });
  });

  void sendPasswordActivationCode(emailConfig, {
    to: usuario.email,
    code,
  }).catch(async (emailError) => {
    try {
      await invalidateCodigoVerificacao({
        codigoId: codigoCriado.id,
        usuarioId: usuario.id,
        usadoEm: new Date(),
      });
    } catch (cleanupError) {
      console.error(
        new AggregateError(
          [emailError, cleanupError],
          'Falha no envio do e-mail e na invalidação do código',
        ),
      );

      return;
    }

    console.error(emailError);
  });

  return { nextStep: 'verificationCode' };
}

/**
 * @param {{ email: string, senha: string, emailConfig: Parameters<typeof sendLoginMfaCode>[0] }} input
 * @returns {Promise<import('#core/types/module.js').TenantContext | { mfaRequired: true, userId: string, mfaCodeId: string }>}
 */
export async function authenticateWithPassword({ email, senha, emailConfig }) {
  const usuario = await getUserEmailAndPassword({ email });
  const senhaValida = usuario?.senhaHash ? await bcrypt.compare(senha, usuario.senhaHash) : false;

  if (!usuario || !usuario.ativo || !senhaValida || !ROLES_VALIDOS.includes(usuario.role)) {
    throw unauthorizedError(ERROR_CODES.AUTH_INVALID_CREDENTIALS, 'E-mail ou senha inválidos');
  }

  // Depois da senha e antes do MFA: tenant bloqueado não gera código (M1).
  const acesso = exigirAcessoDoUsuario(usuario);

  if (usuario.mfaAtivo) {
    return requestLoginMfaCode(usuario, emailConfig);
  }

  return toTenantContext(usuario, acesso);
}

/**
 * Gera, salva (hasheado) e envia por e-mail o código de MFA — chamada só
 * depois que a senha já foi validada em `authenticateWithPassword`.
 *
 * @param {{ id: string, tenantId: string, email: string }} usuario
 * @param {Parameters<typeof sendLoginMfaCode>[0]} emailConfig
 */
async function requestLoginMfaCode(usuario, emailConfig) {
  const now = new Date();
  const code = String(randomInt(LOGIN_MFA.CODE_MIN_VALUE, LOGIN_MFA.CODE_MAX_VALUE_EXCLUSIVE));
  const codigoHash = await bcrypt.hash(code, LOGIN_MFA.CODE_HASH_ROUNDS);

  const codigoCriado = await runInTransaction(async (repository) => {
    await repository.invalidateUnusedCodigosVerificacao({
      usuarioId: usuario.id,
      proposito: 'login_mfa',
      usadoEm: now,
    });

    return repository.createCodigoVerificacao({
      usuarioId: usuario.id,
      tenantId: usuario.tenantId,
      proposito: 'login_mfa',
      codigoHash,
      expiraEm: new Date(now.getTime() + LOGIN_MFA.EXPIRATION_MS),
    });
  });

  // Ao contrário de identifyEmail, aqui NÃO é fire-and-forget: MFA é um
  // portão obrigatório sem caminho alternativo — se o e-mail falhar, o
  // usuário fica esperando um código que nunca chega. Propaga o erro
  // (sendLoginMfaCode já lança EMAIL_UNAVAILABLE) em vez de mascarar.
  sendLoginMfaCode(emailConfig, { to: usuario.email, code });

  return { mfaRequired: true, userId: usuario.id, mfaCodeId: codigoCriado.id };
}

/**
 * Reenvia um novo código de MFA usando o usuário já autenticado no cookie `mfa_token`,
 * invalidando o código anterior.
 *
 * @param {{ userId: string, emailConfig: Parameters<typeof sendLoginMfaCode>[0] }} input
 */
export async function resendLoginMfaCode({ userId, emailConfig }) {
  const usuario = await getUserById({ userId });

  if (!usuario || !usuario.ativo || !usuario.mfaAtivo || !ROLES_VALIDOS.includes(usuario.role)) {
    throw unauthorizedError(
      ERROR_CODES.AUTH_INVALID_MFA_TOKEN,
      'Sessão de verificação inválida ou expirada',
    );
  }

  exigirAcessoDoUsuario(usuario);

  return requestLoginMfaCode(usuario, emailConfig);
}

/** @param {{ email: string, verificationCode: string }} input */
export async function verifyActivationCode({ email, verificationCode }) {
  const usuario = await getUserEmailAndPassword({ email });

  if (!usuario || usuario.senhaHash) {
    throw unauthorizedError(
      ERROR_CODES.AUTH_INVALID_ACTIVATION_CODE,
      'Código inválido ou expirado',
    );
  }

  const registro = await getLatestCodigoVerificacao({
    usuarioId: usuario.id,
    proposito: 'ativacao_senha',
  });
  const now = new Date();

  if (!isCodigoVerificacaoUsable(registro, now, PASSWORD_ACTIVATION.MAX_ATTEMPTS)) {
    throw unauthorizedError(
      ERROR_CODES.AUTH_INVALID_ACTIVATION_CODE,
      'Código inválido ou expirado',
    );
  }

  const codigoValido = await bcrypt.compare(verificationCode, registro.codigoHash);

  if (!codigoValido) {
    await incrementCodigoVerificacaoAttempts({
      codigoId: registro.id,
      validAfter: now,
      maxAttempts: PASSWORD_ACTIVATION.MAX_ATTEMPTS,
      incrementBy: PASSWORD_ACTIVATION.ATTEMPT_INCREMENT,
    });

    throw unauthorizedError(
      ERROR_CODES.AUTH_INVALID_ACTIVATION_CODE,
      'Código inválido ou expirado',
    );
  }

  return { userId: usuario.id, activationCodeId: registro.id };
}

/** @param {{ userId: string, mfaCodeId: string, verificationCode: string }} input */
export async function verifyLoginMfaCode({ userId, mfaCodeId, verificationCode }) {
  const registro = await getLatestCodigoVerificacao({
    usuarioId: userId,
    proposito: 'login_mfa',
  });
  const now = new Date();

  if (
    !isCodigoVerificacaoUsable(registro, now, LOGIN_MFA.MAX_ATTEMPTS) ||
    registro.id !== mfaCodeId
  ) {
    throw unauthorizedError(ERROR_CODES.AUTH_INVALID_MFA_CODE, 'Código inválido ou expirado');
  }

  const codigoValido = await bcrypt.compare(verificationCode, registro.codigoHash);

  if (!codigoValido) {
    await incrementCodigoVerificacaoAttempts({
      codigoId: registro.id,
      validAfter: now,
      maxAttempts: LOGIN_MFA.MAX_ATTEMPTS,
      incrementBy: LOGIN_MFA.ATTEMPT_INCREMENT,
    });

    throw unauthorizedError(ERROR_CODES.AUTH_INVALID_MFA_CODE, 'Código inválido ou expirado');
  }

  const usuario = await getUserById({ userId });

  if (!usuario || !usuario.ativo || !ROLES_VALIDOS.includes(usuario.role)) {
    throw unauthorizedError(ERROR_CODES.AUTH_USER_INACTIVE, 'Usuário inativo');
  }

  return toTenantContext(usuario, exigirAcessoDoUsuario(usuario));
}

/** @param {{ userId: string, activationCodeId: string, senha: string }} input */
export async function activatePassword({ userId, activationCodeId, senha }) {
  const senhaHash = await bcrypt.hash(senha, PASSWORD_POLICY.HASH_ROUNDS);
  const now = new Date();
  const usuario = await runInTransaction(async (repository) => {
    const codigoAtualizado = await repository.consumeCodigoVerificacao({
      userId,
      codigoId: activationCodeId,
      usadoEm: now,
      validAfter: now,
    });

    if (codigoAtualizado.count !== PASSWORD_ACTIVATION.EXPECTED_UPDATE_COUNT) {
      throw unauthorizedError(
        ERROR_CODES.AUTH_INVALID_ACTIVATION_TOKEN,
        'Token de ativação inválido ou expirado',
      );
    }

    const usuarioAtualizado = await repository.setUserPasswordIfMissing({
      userId,
      senhaHash,
    });

    if (usuarioAtualizado.count !== PASSWORD_ACTIVATION.EXPECTED_UPDATE_COUNT) {
      throw conflictError(ERROR_CODES.AUTH_PASSWORD_ALREADY_SET, 'Este usuário já possui senha');
    }

    const usuarioAtual = await repository.getUserById({ userId });

    if (!usuarioAtual.ativo || !ROLES_VALIDOS.includes(usuarioAtual.role)) {
      throw unauthorizedError(ERROR_CODES.AUTH_USER_INACTIVE, 'Usuário inativo');
    }

    // Dentro da transação: tenant bloqueado desfaz o consumo do código e a senha (M1).
    exigirAcessoDoUsuario(usuarioAtual);

    return usuarioAtual;
  });

  return toTenantContext(usuario, exigirAcessoDoUsuario(usuario));
}

/**
 * @param {{ userId: string }} input
 * @returns {Promise<import('#core/types/module.js').TenantContext>}
 */
export async function getUserContext({ userId }) {
  const usuario = await getUserById({ userId });

  if (!usuario || !usuario.ativo || !ROLES_VALIDOS.includes(usuario.role)) {
    throw unauthorizedError(
      ERROR_CODES.AUTH_INVALID_REFRESH_TOKEN,
      'Refresh token inválido ou expirado',
    );
  }

  // O refresh é onde a sessão aberta cai: até 15 min depois da suspensão (M1).
  return toTenantContext(usuario, exigirAcessoDoUsuario(usuario));
}

/**
 * Usuário da sessão (`/auth/me`): o `TenantContext` do token mais os
 * módulos contratados, as feature flags ligadas e o status do tenant
 * (`tenantStatus`, M1), mais os aceites legais pendentes (`legal`, M2: com
 * pendência, o front mostra só a tela de aceite) e o resumo do guia de
 * configuração (`onboarding`, M3: score, oculto e obrigatórios feitos; `null`
 * para quem não é DONO). Nenhum deles viaja no JWT de propósito — mudam por
 * ação do MASTER e o token duraria com o valor velho. É só pra UX (menu,
 * aviso de `past_due`): quem bloqueia de verdade é `exigirModuloAtivo`/
 * `exigirFeature` em cada rota e o login/refresh para o status.
 *
 * @param {import('#core/types/module.js').TenantContext} tenantContext
 */
export async function getSessionUser(tenantContext) {
  const [modulosAtivos, featuresAtivas, tenantStatus, legal, onboarding] = await Promise.all([
    listarModulosAtivos(tenantContext.tenantId),
    listarFeaturesAtivas(tenantContext.tenantId),
    statusDoTenant(tenantContext.tenantId),
    pendenciasLegais(tenantContext),
    resumoOnboarding(tenantContext),
  ]);

  return { ...tenantContext, modulosAtivos, featuresAtivas, tenantStatus, legal, onboarding };
}

/**
 * Dados de conta pra tela de configurações — não é `getUserContext`
 * (aquele monta o `TenantContext` que vai dentro do JWT); este devolve o
 * que a UI precisa renderizar e nunca o `senhaHash`.
 *
 * @param {{ userId: string }} input
 */
export async function getUserSettings({ userId }) {
  const usuario = await getUserById({ userId });

  if (!usuario || !usuario.ativo || !ROLES_VALIDOS.includes(usuario.role)) {
    throw unauthorizedError(ERROR_CODES.AUTH_USER_INACTIVE, 'Usuário inativo');
  }

  return {
    nome: usuario.nome,
    email: usuario.email,
    role: /** @type {import('#core/types/module.js').Role} */ (usuario.role),
    mfaAtivo: usuario.mfaAtivo,
  };
}

/** @param {{ userId: string }} input */
export async function enableMfa({ userId }) {
  const usuario = await getUserById({ userId });

  if (!usuario || !usuario.ativo || !ROLES_VALIDOS.includes(usuario.role)) {
    throw unauthorizedError(ERROR_CODES.AUTH_USER_INACTIVE, 'Usuário inativo');
  }

  // Ligar não exige senha de novo — aumentar segurança não precisa de
  // fricção extra (diferente de desligar, ver disableMfa).
  return setMfaAtivo({ userId, ativo: true });
}

/** @param {{ userId: string, senha: string }} input */
export async function disableMfa({ userId, senha }) {
  const usuario = await getUserById({ userId });

  if (!usuario || !usuario.ativo || !ROLES_VALIDOS.includes(usuario.role)) {
    throw unauthorizedError(ERROR_CODES.AUTH_USER_INACTIVE, 'Usuário inativo');
  }

  const senhaValida = usuario.senhaHash ? await bcrypt.compare(senha, usuario.senhaHash) : false;

  if (!senhaValida) {
    throw unauthorizedError(ERROR_CODES.AUTH_INVALID_CREDENTIALS, 'Senha inválida');
  }

  return setMfaAtivo({ userId, ativo: false });
}

/**
 * De quem é a tentativa, para o log de acessos (M4): o usuário e o tenant
 * pelo e-mail ou pelo id, ou `null` quando não existe (o e-mail digitado
 * nunca vai para o log).
 *
 * @param {{ email?: string, userId?: string }} chave
 * @returns {Promise<{ usuarioId: string, tenantId: string } | null>}
 */
export async function quemTentou({ email, userId }) {
  const usuario = email
    ? await getUserEmailAndPassword({ email })
    : userId
      ? await getUserById({ userId })
      : null;

  return usuario ? { usuarioId: usuario.id, tenantId: usuario.tenantId } : null;
}

/**
 * O contexto do token. Na janela de exportação (M5), leva `janelaExportacao`.
 *
 * @param {{ id: string, tenantId: string, role: string }} usuario
 * @param {ReturnType<typeof exigirAcessoDoUsuario>} [acesso]
 */
function toTenantContext(usuario, acesso = null) {
  return {
    tenantId: usuario.tenantId,
    userId: usuario.id,
    role: /** @type {import('#core/types/module.js').Role} */ (usuario.role),
    ...claimsDoAcesso(acesso),
  };
}

/** @param {string} code @param {string} message */
function unauthorizedError(code, message) {
  return new AppError({
    code,
    message,
    statusCode: HTTP_STATUS.UNAUTHORIZED,
  });
}

/** @param {string} code @param {string} message */
function conflictError(code, message) {
  return new AppError({
    code,
    message,
    statusCode: HTTP_STATUS.CONFLICT,
  });
}

/**
 * @param {{ usadoEm: Date | null, expiraEm: Date, tentativas: number } | null} registro
 * @param {Date} now
 * @param {number} maxAttempts
 */
function isCodigoVerificacaoUsable(registro, now, maxAttempts) {
  return Boolean(
    registro &&
    registro.usadoEm === null &&
    registro.expiraEm > now &&
    registro.tentativas < maxAttempts,
  );
}
