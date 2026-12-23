/**
 * @file Executa os casos de uso de password recovery, na área de autenticação; coordena
 * validação, regras e operações dos adapters.
 */
import { randomInt } from 'node:crypto';

import bcrypt from 'bcryptjs';

import { PASSWORD_POLICY, PASSWORD_RECOVERY } from '#core/auth/constants.js';
import { sendPasswordRecoveryCode } from '#core/email/smtp.js';
import { AppError } from '#core/errors/app-error.js';
import { ROLES_VALIDOS } from '#core/types/module.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  getLatestCodigoVerificacao,
  getUserEmailAndPassword,
  incrementCodigoVerificacaoAttempts,
  invalidateCodigoVerificacao,
} from '../repositories/login.repository.js';
import { createRecoveryCode, replacePassword } from './password-recovery-transaction.service.js';

const REQUEST_MESSAGE =
  'Se houver uma conta ativa com este e-mail, você receberá um código de recuperação.';

/**
 * Responde igual, e sem esperar o envio, exista a conta ou não: erro ou demora
 * que só ocorre com conta existente revelaria quais e-mails estão cadastrados.
 */
export async function requestPasswordRecovery({ email, emailConfig }) {
  const usuario = await getUserEmailAndPassword({ email });

  if (canRecover(usuario)) {
    void deliverRecoveryCode({ usuario, emailConfig }).catch((error) =>
      logFailure('envio', usuario, error),
    );
  }

  return { message: REQUEST_MESSAGE };
}

async function deliverRecoveryCode({ usuario, emailConfig }) {
  const code = String(
    randomInt(PASSWORD_RECOVERY.CODE_MIN_VALUE, PASSWORD_RECOVERY.CODE_MAX_VALUE_EXCLUSIVE),
  );
  const codigoHash = await bcrypt.hash(code, PASSWORD_RECOVERY.CODE_HASH_ROUNDS);
  const registro = await createRecoveryCode({ usuario, codigoHash, now: new Date() });

  if (!registro) {
    return;
  }

  try {
    await sendPasswordRecoveryCode(emailConfig, { to: usuario.email, code });
  } catch (error) {
    logFailure('envio', usuario, error);

    // Libera um novo pedido sem esperar o intervalo entre códigos.
    await invalidateCodigoVerificacao({
      codigoId: registro.id,
      usuarioId: usuario.id,
      usadoEm: new Date(),
    }).catch((cleanupError) => logFailure('invalidação do código', usuario, cleanupError));
  }
}

/** Só id e códigos: a mensagem do SMTP pode trazer o e-mail do destinatário. */
function logFailure(etapa, usuario, error) {
  const codes = [error?.code ?? error?.name, error?.cause?.code].filter(Boolean).join('/');

  console.error(`[recuperacao-senha] ${etapa} falhou para o usuário ${usuario.id}: ${codes}`);
}

export async function resetPassword({ email, verificationCode, senha }) {
  const usuario = await getUserEmailAndPassword({ email });

  if (!canRecover(usuario)) {
    throw invalidCode();
  }

  const registro = await getLatestCodigoVerificacao({
    usuarioId: usuario.id,
    proposito: PASSWORD_RECOVERY.PURPOSE,
  });
  const now = new Date();

  if (
    !registro ||
    registro.usadoEm ||
    registro.expiraEm <= now ||
    registro.tentativas >= PASSWORD_RECOVERY.MAX_ATTEMPTS
  ) {
    throw invalidCode();
  }

  // Reserva cada tentativa antes de comparar para limitar também requisições simultâneas.
  const attempt = await incrementCodigoVerificacaoAttempts({
    codigoId: registro.id,
    validAfter: now,
    maxAttempts: PASSWORD_RECOVERY.MAX_ATTEMPTS,
    incrementBy: PASSWORD_RECOVERY.ATTEMPT_INCREMENT,
  });

  if (
    attempt.count !== PASSWORD_RECOVERY.EXPECTED_UPDATE_COUNT ||
    !(await bcrypt.compare(verificationCode, registro.codigoHash))
  ) {
    throw invalidCode();
  }

  const senhaHash = await bcrypt.hash(senha, PASSWORD_POLICY.HASH_ROUNDS);

  await replacePassword({
    usuario,
    codigoId: registro.id,
    senhaHash,
    now: new Date(),
    invalidCode,
  });

  return { message: 'Senha redefinida. Entre com sua nova senha.' };
}

function canRecover(usuario) {
  return usuario?.ativo && usuario.senhaHash && ROLES_VALIDOS.includes(usuario.role);
}

function invalidCode() {
  return new AppError({
    statusCode: HTTP_STATUS.UNAUTHORIZED,
    code: ERROR_CODES.AUTH_INVALID_RECOVERY_CODE,
    message: 'Código inválido ou expirado. Solicite um novo código.',
  });
}
