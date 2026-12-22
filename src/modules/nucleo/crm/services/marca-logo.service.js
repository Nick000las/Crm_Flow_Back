/**
 * @file SERVICE: logo do tenant para o PDF do orçamento (VEN-05). Só o DONO grava, pela rota de
 * Configurações, com o tenant vindo do token. Aceita PNG ou JPEG em data URI, confere os bytes
 * (magic bytes do formato declarado e base64 canônico), recusa SVG e qualquer outra coisa, e teto
 * de 200 KB, o mesmo que o PDF exige ao ler. Não busca URL.
 */
import { Buffer } from 'node:buffer';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarTemaDoTenant,
  gravarLogoNoTema,
  removerLogoDoTema,
} from '../adapters/crm-marca.repository.js';
import { PDF_ORCAMENTO } from '../constants/orcamentos.js';

export const MARCA_LOGO = Object.freeze({
  TAMANHO_MAXIMO_BYTES: PDF_ORCAMENTO.LOGO_MAXIMA_BYTES,
  CORPO_MAXIMO_BYTES: PDF_ORCAMENTO.LOGO_CORPO_MAXIMO_BYTES,
  MOTIVOS: Object.freeze({
    FORMATO: 'formato_invalido',
    TIPO: 'tipo_invalido',
    TAMANHO: 'tamanho_excedido',
  }),
});

const DATA_URI = /^data:(image\/png|image\/jpeg);base64,([A-Za-z0-9+/]*={0,2})$/;
const BASE64_BLOCO_BYTES = 3;
const BASE64_BLOCO_CARACTERES = 4;
const ASSINATURA = Object.freeze({
  'image/png': Buffer.from('89504e470d0a1a0a', 'hex'),
  'image/jpeg': Buffer.from('ffd8ff', 'hex'),
});
const MENSAGEM_TIPO = 'Envie uma imagem PNG ou JPEG.';
const MENSAGEM_TAMANHO = 'A logo passa de 200 KB. Envie uma imagem menor.';
const MENSAGEM_FORMATO = 'A logo não está em formato válido (data:image/png ou jpeg em base64).';
const TAMANHO_BASE64_MAXIMO =
  Math.ceil(MARCA_LOGO.TAMANHO_MAXIMO_BYTES / BASE64_BLOCO_BYTES) * BASE64_BLOCO_CARACTERES;

/**
 * 400 `VALIDATION_ERROR` com `details.motivo` (código de `MARCA_LOGO.MOTIVOS`).
 *
 * @param {string} motivo
 * @param {string} mensagem
 */
function erroDeLogo(motivo, mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: mensagem,
    fields: { logo: [mensagem] },
    details: { motivo },
  });
}

/**
 * Confere a logo recebida. Devolve a data URI original quando passa; lança 400 com o motivo.
 *
 * @param {unknown} valor
 * @returns {string}
 */
export function validarLogoDoDono(valor) {
  if (typeof valor !== 'string') {
    throw erroDeLogo(MARCA_LOGO.MOTIVOS.TIPO, MENSAGEM_TIPO);
  }

  const encontrada = DATA_URI.exec(valor);

  if (!encontrada) {
    // Não casou com PNG/JPEG em base64: SVG, GIF, WEBP, URL ou texto qualquer.
    const pareceImagem = valor.startsWith('data:image/') || valor.startsWith('data:');

    throw pareceImagem
      ? erroDeLogo(MARCA_LOGO.MOTIVOS.TIPO, MENSAGEM_TIPO)
      : erroDeLogo(MARCA_LOGO.MOTIVOS.FORMATO, MENSAGEM_FORMATO);
  }

  const [, mime, base64] = /** @type {[string, string, string]} */ (encontrada);

  if (base64.length > TAMANHO_BASE64_MAXIMO) {
    throw erroDeLogo(MARCA_LOGO.MOTIVOS.TAMANHO, MENSAGEM_TAMANHO);
  }

  const bytes = Buffer.from(base64, 'base64');

  if (bytes.toString('base64') !== base64) {
    throw erroDeLogo(MARCA_LOGO.MOTIVOS.FORMATO, MENSAGEM_FORMATO);
  }

  const assinatura = ASSINATURA[/** @type {keyof typeof ASSINATURA} */ (mime)];

  if (!bytes.subarray(0, assinatura.length).equals(assinatura)) {
    throw erroDeLogo(MARCA_LOGO.MOTIVOS.TIPO, MENSAGEM_TIPO);
  }

  if (bytes.length > MARCA_LOGO.TAMANHO_MAXIMO_BYTES) {
    throw erroDeLogo(MARCA_LOGO.MOTIVOS.TAMANHO, MENSAGEM_TAMANHO);
  }

  return valor;
}

/**
 * A logo atual do tenant, ou null. Lê só a chave `logo`; tema ausente ou fora do formato, null.
 *
 * @param {string} tenantId
 * @returns {Promise<{ logo: string | null }>}
 */
export async function obterLogoDaMarca(tenantId) {
  const tema = await buscarTemaDoTenant(tenantId);
  const logo =
    tema && typeof tema === 'object' && !Array.isArray(tema) && typeof tema.logo === 'string'
      ? tema.logo
      : null;

  return { logo };
}

/**
 * Troca a logo do tenant do token. Valida antes de gravar; o resto do tema fica como está.
 *
 * @param {string} tenantId
 * @param {unknown} valor
 * @returns {Promise<{ logo: string }>}
 */
export async function salvarLogoDaMarca(tenantId, valor) {
  const logo = validarLogoDoDono(valor);

  await gravarLogoNoTema(tenantId, logo);

  return { logo };
}

/**
 * Remove a logo do tenant do token. Idempotente.
 *
 * @param {string} tenantId
 * @returns {Promise<{ logo: null }>}
 */
export async function removerLogoDaMarca(tenantId) {
  await removerLogoDoTema(tenantId);

  return { logo: null };
}
