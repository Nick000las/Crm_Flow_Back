/**
 * @file Payloads do webhook do WhatsApp no formato oficial da Meta (`whatsapp_business_account`), com números e ids fictícios, para os testes.…
 */
import { Buffer } from 'node:buffer';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * Payloads do webhook do WhatsApp no formato oficial da Meta
 * (`whatsapp_business_account`), com números e ids fictícios, para os testes.
 * Todos usam o mesmo `phone_number_id` (`PHONE_NUMBER_ID`) e o mesmo contato
 * (`WA_ID`); os status apontam para a mensagem de saída `ID_DA_SAIDA`.
 *
 * - `texto`: uma mensagem de texto.
 * - `imagem`: uma imagem JPEG com legenda (mídia `300000000000001`).
 * - `figurinha`: um `sticker` (vira tipo `outro`).
 * - `status-sent`, `status-delivered`, `status-read`: o ciclo de entrega.
 */

export const PHONE_NUMBER_ID = '200000000000001';
export const WA_ID = '5511911112222';
export const ID_DA_SAIDA = 'wamid.FICTICIO.SAIDA.0001';

export const FIXTURES = Object.freeze([
  'texto',
  'imagem',
  'figurinha',
  'status-sent',
  'status-delivered',
  'status-read',
]);

/**
 * Os bytes do arquivo (como a Meta mandaria) e o JSON lido.
 *
 * @param {(typeof FIXTURES)[number]} nome
 * @returns {{ corpo: Buffer, json: any }}
 */
export function carregarFixture(nome) {
  const corpo = readFileSync(new URL(`./${nome}.json`, import.meta.url));

  return { corpo, json: JSON.parse(corpo.toString('utf8')) };
}

/**
 * O `value` do primeiro `changes[]`: o que vira job na fila de entrada.
 *
 * @param {(typeof FIXTURES)[number]} nome
 */
export function valueDaFixture(nome) {
  return carregarFixture(nome).json.entry[0].changes[0].value;
}

/**
 * `X-Hub-Signature-256` do corpo com o segredo do app.
 *
 * @param {Buffer | string} corpo
 * @param {string} segredo
 */
export function assinar(corpo, segredo) {
  const bytes = typeof corpo === 'string' ? Buffer.from(corpo, 'utf8') : corpo;

  return `sha256=${createHmac('sha256', segredo).update(bytes).digest('hex')}`;
}
