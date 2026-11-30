/**
 * @file A chave do ambiente, lida a cada uso: trocar o `.env` e reiniciar basta.
 */
import { createHash, randomBytes } from 'node:crypto';

import { chaveDoAmbiente, cifrar, decifrar } from '#core/crypto/cifra.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * Token do link de formulário (FM2). 32 bytes aleatórios em base64url: não é
 * id nem uuid, e não dá para adivinhar. No banco só ficam o SHA-256, para a
 * busca, e uma cópia cifrada com AES-256-GCM (`#core/crypto/cifra.js`), para
 * "copiar de novo" devolver o mesmo link. A chave vem de FORMS_TOKEN_KEY.
 */

const BYTES_DO_TOKEN = 32;

/** @returns {string} */
export function gerarToken() {
  return randomBytes(BYTES_DO_TOKEN).toString('base64url');
}

/**
 * @param {string} token
 * @returns {Buffer}
 */
export function hashDoToken(token) {
  return createHash('sha256').update(token, 'utf8').digest();
}

/**
 * A chave do ambiente, lida a cada uso: trocar o `.env` e reiniciar basta.
 *
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {Buffer}
 */
export function chaveDosLinks(ambiente = process.env) {
  const chave = chaveDoAmbiente('FORMS_TOKEN_KEY', ambiente);

  if (!chave) {
    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.FORMS_UNAVAILABLE,
      message: 'Os links de formulário não estão configurados neste servidor',
    });
  }

  return chave;
}

/**
 * @param {string} token
 * @param {Buffer} chave
 * @returns {Buffer} iv, tag e texto cifrado, nessa ordem
 */
export function cifrarToken(token, chave) {
  return cifrar(token, chave);
}

/**
 * @param {Buffer} guardado saída de `cifrarToken`
 * @param {Buffer} chave
 * @returns {string}
 */
export function decifrarToken(guardado, chave) {
  return decifrar(guardado, chave);
}
