/**
 * @file Links assinados dos e-mails (M6 da sprint de negócio): confirmar e
 * descadastrar sem guardar token no banco. O token é `dados.assinatura` em
 * base64url, com HMAC-SHA256 pela chave `EMAIL_TOKEN_KEY` (32 bytes em
 * base64, lida a cada uso, como as outras chaves do core). Os dados levam o
 * propósito, então o token de um link não vale no outro.
 */
import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';

import { chaveDoAmbiente } from '#core/crypto/cifra.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

const VARIAVEL_DA_CHAVE = 'EMAIL_TOKEN_KEY';

/** @param {Buffer} chave @param {string} dados */
const assinar = (chave, dados) => createHmac('sha256', chave).update(dados).digest();

/** A chave está no ambiente? Sem ela, não há link (quem chama decide o erro). */
export function linksConfigurados() {
  return chaveDoAmbiente(VARIAVEL_DA_CHAVE) !== null;
}

/**
 * @param {string} proposito  um de `PROPOSITO_LINK`
 * @param {string} id
 * @param {{ validadeMs?: number, agora?: Date }} [opcoes]  sem validade, não expira
 * @returns {string}
 */
export function assinarLink(proposito, id, { validadeMs, agora = new Date() } = {}) {
  const chave = chaveDoAmbiente(VARIAVEL_DA_CHAVE);

  if (!chave) {
    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EMAIL_UNAVAILABLE,
      message: 'Os links de e-mail não estão configurados neste servidor',
    });
  }

  const dados = Buffer.from(
    JSON.stringify({
      p: proposito,
      id,
      ...(validadeMs !== undefined && { e: agora.getTime() + validadeMs }),
    }),
  ).toString('base64url');

  return `${dados}.${assinar(chave, dados).toString('base64url')}`;
}

/**
 * O id do link, ou `null` se o token não vale: outro propósito, adulterado,
 * expirado, malformado ou sem a chave no servidor.
 *
 * @param {string} proposito
 * @param {string} token
 * @param {Date} [agora]
 * @returns {string | null}
 */
export function lerLink(proposito, token, agora = new Date()) {
  const chave = chaveDoAmbiente(VARIAVEL_DA_CHAVE);
  const [dados, assinatura, ...resto] = String(token ?? '').split('.');

  if (!chave || !dados || !assinatura || resto.length > 0) {
    return null;
  }

  const esperada = assinar(chave, dados);
  const recebida = Buffer.from(assinatura, 'base64url');

  if (recebida.length !== esperada.length || !timingSafeEqual(recebida, esperada)) {
    return null;
  }

  try {
    const { p, id, e } = JSON.parse(Buffer.from(dados, 'base64url').toString('utf8'));

    if (p !== proposito || typeof id !== 'string' || (e !== undefined && !(agora.getTime() < e))) {
      return null;
    }

    return id;
  } catch {
    return null;
  }
}

/**
 * Link absoluto para a página do front, com o token, se houver. Sem
 * `FRONTEND_URL`, só o caminho (como o link de formulário).
 *
 * @param {string} caminho  começa com `/`
 * @param {string} [token]
 * @param {NodeJS.ProcessEnv} [ambiente]
 */
export function linkDoFront(caminho, token, ambiente = process.env) {
  const base = (ambiente.FRONTEND_URL ?? '').replace(/\/+$/, '');

  return `${base}${caminho}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
}
