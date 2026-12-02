/**
 * @file Controle de limite de tentativas de login por IP e por par e-mail/IP.
 */
import { createHash } from 'node:crypto';

import { LOGIN_RATE_LIMIT } from '#core/auth/constants.js';
import { incrementarContador, lerContador, zerarContador } from '#core/cache/contador-janela.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS, TIME_UNITS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * Limite de tentativas do login (S0-01), sobre `#core/cache/contador-janela.js`.
 *
 * - Senha (`POST /auth/login/password`): falhas por e-mail + IP e, num teto
 *   maior, só por IP. Bloqueado, o pedido nem chega a conferir a senha.
 * - Identificação (`POST /auth/login`): cada "e-mail não encontrado" conta
 *   para o IP; quem informa e-mail existente nunca é barrado.
 *
 * As chaves levam o hash SHA-256 do e-mail (já normalizado pelo schema) e do
 * IP — nenhum dado pessoal em claro no Redis.
 */

const { WINDOW_MS, KEY_PREFIX } = LOGIN_RATE_LIMIT;

/** @param {string} valor */
function hash(valor) {
  return createHash('sha256').update(valor).digest('hex');
}

/** @param {{ email: string, ip: string }} input */
function chavesDeSenha({ email, ip }) {
  return {
    emailIp: `${KEY_PREFIX}senha:email-ip:${hash(email)}:${hash(ip)}`,
    ip: `${KEY_PREFIX}senha:ip:${hash(ip)}`,
  };
}

/** @param {string} ip */
function chaveDeIdentificacao(ip) {
  return `${KEY_PREFIX}identificacao:ip:${hash(ip)}`;
}

/**
 * 429 `RATE_LIMITED`, igual para qualquer e-mail (não revela se existe).
 *
 * @param {number} restanteMs
 */
export function erroMuitasTentativas(restanteMs) {
  const segundos = Math.max(1, Math.ceil(restanteMs / TIME_UNITS.MILLISECONDS_PER_SECOND));

  return new AppError({
    statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
    code: ERROR_CODES.RATE_LIMITED,
    message: LOGIN_RATE_LIMIT.MESSAGE,
    headers: { 'Retry-After': String(segundos) },
  });
}

/**
 * Lança 429 se o par e-mail + IP ou o IP já estourou o limite de senha.
 *
 * @param {{ email: string, ip: string }} input
 */
export async function exigirSenhaLiberada(input) {
  const chaves = chavesDeSenha(input);
  const [porEmailIp, porIp] = await Promise.all([
    lerContador(chaves.emailIp),
    lerContador(chaves.ip),
  ]);

  const bloqueios = [
    porEmailIp.total >= LOGIN_RATE_LIMIT.MAX_PASSWORD_FAILURES_PER_EMAIL_IP && porEmailIp,
    porIp.total >= LOGIN_RATE_LIMIT.MAX_PASSWORD_FAILURES_PER_IP && porIp,
  ].filter(Boolean);

  if (bloqueios.length === 0) {
    return;
  }

  throw erroMuitasTentativas(Math.max(...bloqueios.map((contagem) => contagem.restanteMs)));
}

/**
 * Conta uma senha errada. Devolve as contagens e quais limites esta falha
 * acabou de atingir (para o log registrar o início do bloqueio).
 *
 * @param {{ email: string, ip: string }} input
 */
export async function registrarFalhaDeSenha(input) {
  const chaves = chavesDeSenha(input);
  const [porEmailIp, porIp] = await Promise.all([
    incrementarContador(chaves.emailIp, WINDOW_MS),
    incrementarContador(chaves.ip, WINDOW_MS),
  ]);

  return {
    falhasEmailIp: porEmailIp.total,
    falhasIp: porIp.total,
    bloqueouEmailIp: porEmailIp.total === LOGIN_RATE_LIMIT.MAX_PASSWORD_FAILURES_PER_EMAIL_IP,
    bloqueouIp: porIp.total === LOGIN_RATE_LIMIT.MAX_PASSWORD_FAILURES_PER_IP,
  };
}

/**
 * Acerto de senha: zera só o par e-mail + IP (o teto por IP continua).
 *
 * @param {{ email: string, ip: string }} input
 */
export async function zerarFalhasDeSenha(input) {
  await zerarContador(chavesDeSenha(input).emailIp);
}

/**
 * Conta um "e-mail não encontrado" do IP. Devolve o erro 429 quando o IP já
 * passou do limite (a partir da 21ª na janela), senão `null`.
 *
 * @param {{ ip: string }} input
 * @returns {Promise<{ total: number, erro: AppError | null }>}
 */
export async function registrarEmailNaoEncontrado({ ip }) {
  const contagem = await incrementarContador(chaveDeIdentificacao(ip), WINDOW_MS);
  const estourou = contagem.total > LOGIN_RATE_LIMIT.MAX_UNKNOWN_EMAILS_PER_IP;

  return {
    total: contagem.total,
    erro: estourou ? erroMuitasTentativas(contagem.restanteMs) : null,
  };
}
