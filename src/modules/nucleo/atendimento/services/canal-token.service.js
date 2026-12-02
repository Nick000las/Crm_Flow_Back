/**
 * @file Cifragem e decifragem de tokens de acesso dos canais de atendimento.
 */
import { Buffer } from 'node:buffer';

import { chaveDoAmbiente, cifrar, decifrar } from '#core/crypto/cifra.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * Token de acesso da Meta de cada canal, guardado cifrado em
 * `canais.token_cifrado` (TEXT): AES-256-GCM do core (`#core/crypto`), em
 * base64. A chave vem de `CANAL_TOKEN_KEY`, lida a cada uso. Usado pelo
 * cadastro de canais (grava) e pelo job de mídia (lê). O token nunca vai
 * para log nem para resposta.
 */

const VARIAVEL_DA_CHAVE = 'CANAL_TOKEN_KEY';

/**
 * @param {NodeJS.ProcessEnv} ambiente
 * @returns {Buffer}
 */
function chaveDosCanais(ambiente) {
  const chave = chaveDoAmbiente(VARIAVEL_DA_CHAVE, ambiente);

  if (!chave) {
    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: 'Os canais de atendimento não estão configurados neste servidor',
    });
  }

  return chave;
}

/**
 * @param {string} token  o token de acesso da Meta, em claro
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {string} o valor de `canais.token_cifrado`
 */
export function cifrarTokenDoCanal(token, ambiente = process.env) {
  return cifrar(token, chaveDosCanais(ambiente)).toString('base64');
}

/**
 * Lança 503 sem a chave; com chave errada ou valor adulterado, lança o erro
 * da cifra.
 *
 * @param {string} guardado  o valor de `canais.token_cifrado`
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {string}
 */
export function decifrarTokenDoCanal(guardado, ambiente = process.env) {
  return decifrar(Buffer.from(guardado, 'base64'), chaveDosCanais(ambiente));
}
