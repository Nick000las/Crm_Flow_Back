/**
 * @file Bytes iniciais válidos de cada MIME aceito (em hexadecimal), para testes. `amostra(mime)` devolve um conteúdo pequeno que passa na ass…
 */
import { Buffer } from 'node:buffer';

/**
 * Bytes iniciais válidos de cada MIME aceito (em hexadecimal), para testes. `amostra(mime)`
 * devolve um conteúdo pequeno que passa na assinatura do tipo.
 */
export const AMOSTRAS = Object.freeze({
  'image/jpeg': 'ffd8ffe0',
  'image/png': '89504e470d0a1a0a',
  // RIFF....WEBP
  'image/webp': '524946460000000057454250',
  // OggS
  'audio/ogg': '4f676753',
  // ID3
  'audio/mpeg': '494433',
  // ....ftypM4A
  'audio/mp4': '00000020667479704d344120',
  // ADTS
  'audio/aac': 'fff15080',
  // #!AMR
  'audio/amr': '2321414d520a',
  // ....ftypmp42
  'video/mp4': '00000018667479706d703432',
  // ....ftyp3gp4
  'video/3gpp': '000000146674797033677034',
  // %PDF-1.7
  'application/pdf': '255044462d312e37',
});

const ENCHIMENTO_BYTES = 32;

/**
 * @param {keyof typeof AMOSTRAS} mime
 * @param {number} [enchimento]  bytes depois da assinatura
 */
export function amostra(mime, enchimento = ENCHIMENTO_BYTES) {
  return Buffer.concat([Buffer.from(AMOSTRAS[mime], 'hex'), Buffer.alloc(enchimento)]);
}
