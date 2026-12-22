/**
 * @file O token do link público de autoagendamento (S3-B01): 32 bytes aleatórios em base64url,
 * sem relação com id, tenant ou data, então não dá para adivinhar. No banco ficam só o SHA-256,
 * para a busca, e uma cópia cifrada (AES-256-GCM), para o dono copiar de novo. A chave vem do
 * ambiente a cada uso; a decifra tenta as chaves aceitas, então trocar de uma para a outra não
 * perde os links que já existem.
 */
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';

import { chaveDoAmbiente, cifrar, decifrar } from '#core/crypto/cifra.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  CAMINHO_DA_PAGINA_DE_AGENDAMENTO,
  CHAVES_DO_TOKEN_DO_LINK,
} from '../constants/link-de-agendamento.js';

const BYTES_DO_TOKEN = 32;

/** @returns {string} */
export function gerarTokenDoLink() {
  return randomBytes(BYTES_DO_TOKEN).toString('base64url');
}

/**
 * @param {string} token
 * @returns {Buffer}
 */
export function hashDoTokenDoLink(token) {
  return createHash('sha256').update(token, 'utf8').digest();
}

/**
 * As chaves válidas do ambiente, na ordem de preferência.
 *
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {Buffer[]}
 */
function chavesDoAmbiente(ambiente = process.env) {
  return CHAVES_DO_TOKEN_DO_LINK.map((nome) => chaveDoAmbiente(nome, ambiente)).filter(Boolean);
}

const erroSemChave = () =>
  new AppError({
    statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    code: ERROR_CODES.AGENDA_LINK_UNAVAILABLE,
    message: 'O link de agendamento não está configurado neste servidor',
  });

/**
 * @param {string} token
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {Buffer} iv, tag e texto cifrado
 */
export function cifrarTokenDoLink(token, ambiente = process.env) {
  const [chave] = chavesDoAmbiente(ambiente);

  if (!chave) {
    throw erroSemChave();
  }

  return cifrar(token, chave);
}

/**
 * @param {Buffer} guardado
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {string}
 */
export function decifrarTokenDoLink(guardado, ambiente = process.env) {
  const chaves = chavesDoAmbiente(ambiente);

  if (chaves.length === 0) {
    throw erroSemChave();
  }

  for (const chave of chaves) {
    try {
      return decifrar(Buffer.from(guardado), chave);
    } catch {
      // Chave errada: a tag do GCM não confere. Tenta a próxima.
    }
  }

  throw erroSemChave();
}

/**
 * @param {string} token
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {string} absoluto se `FRONTEND_URL` existe; senão, o caminho
 */
export function urlDoLinkDeAgendamento(token, ambiente = process.env) {
  const base = (ambiente.FRONTEND_URL ?? '').replace(/\/+$/u, '');

  return `${base}${CAMINHO_DA_PAGINA_DE_AGENDAMENTO}${token}`;
}
