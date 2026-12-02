/**
 * @file Cifra simétrica do core: AES-256-GCM com IV aleatório de 12 bytes. Serve para guardar no banco um segredo que precisa voltar ao texto…
 */
import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Cifra simétrica do core: AES-256-GCM com IV aleatório de 12 bytes. Serve
 * para guardar no banco um segredo que precisa voltar ao texto original (o
 * link de formulário do CRM, o token do canal do atendimento). A saída é
 * `iv | tag | texto cifrado`, nessa ordem: é o formato que o CRM já grava
 * desde o FM2, e mudá-lo quebra o que está no banco.
 *
 * A tag de autenticação faz a decifra falhar (lança) com chave errada ou com
 * qualquer byte adulterado.
 */

/** Tamanho da chave do AES-256, em bytes. */
export const BYTES_DA_CHAVE = 32;

const BYTES_DO_IV = 12;
const BYTES_DA_TAG = 16;
const ALGORITMO = 'aes-256-gcm';

/**
 * @param {string} texto
 * @param {Buffer} chave  32 bytes
 * @returns {Buffer} iv, tag e texto cifrado, nessa ordem
 */
export function cifrar(texto, chave) {
  const iv = randomBytes(BYTES_DO_IV);
  const cifra = createCipheriv(ALGORITMO, chave, iv);
  const cifrado = Buffer.concat([cifra.update(texto, 'utf8'), cifra.final()]);

  return Buffer.concat([iv, cifra.getAuthTag(), cifrado]);
}

/**
 * @param {Buffer} guardado  saída de `cifrar`
 * @param {Buffer} chave  32 bytes
 * @returns {string}
 */
export function decifrar(guardado, chave) {
  const iv = guardado.subarray(0, BYTES_DO_IV);
  const tag = guardado.subarray(BYTES_DO_IV, BYTES_DO_IV + BYTES_DA_TAG);
  const decifra = createDecipheriv(ALGORITMO, chave, iv);

  decifra.setAuthTag(tag);

  return Buffer.concat([
    decifra.update(guardado.subarray(BYTES_DO_IV + BYTES_DA_TAG)),
    decifra.final(),
  ]).toString('utf8');
}

/**
 * A chave de 32 bytes em base64 guardada na variável `nome` do ambiente, lida
 * a cada uso (trocar o `.env` e reiniciar basta). Ausente ou com outro
 * tamanho: `null`, e quem chama decide o erro.
 *
 * @param {string} nome
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {Buffer | null}
 */
export function chaveDoAmbiente(nome, ambiente = process.env) {
  const valor = ambiente[nome];

  if (!valor) {
    return null;
  }

  const chave = Buffer.from(valor, 'base64');

  return chave.length === BYTES_DA_CHAVE ? chave : null;
}

/**
 * A variável tem uma chave válida (32 bytes em base64)? Usado pelo `env.js`.
 *
 * @param {string} valor
 */
export function chaveValida(valor) {
  return Buffer.from(valor, 'base64').length === BYTES_DA_CHAVE;
}
