/**
 * @file Validação de assinatura, parsing e enfileiramento de eventos do webhook do WhatsApp.
 */
import { Buffer } from 'node:buffer';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  encerrarFilas,
  enfileirarEntradas,
  enfileirarEventosDeQualidade,
  enfileirarStatusDeTemplates,
} from '../adapters/filas.repository.js';
import { WEBHOOK_WHATSAPP } from '../constants.js';
import { eventosDeQualidade } from '../qualidade/regras.js';
import { CAMPO_DO_STATUS_DE_TEMPLATE } from '../templates/constants.js';

/**
 * Webhook do WhatsApp (C8): a parte HTTP só confere quem chama e põe na fila.
 * Nada é gravado aqui; o tenant só é descoberto no worker, pelo
 * `phone_number_id` (`entrada.service.js`).
 */

/**
 * `X-Hub-Signature-256: sha256=<hex>` é o HMAC-SHA256 do corpo cru com o
 * segredo do app? Comparação em tempo constante; tamanho diferente é só
 * inválida (sem lançar).
 *
 * @param {unknown} corpo  os bytes exatos recebidos
 * @param {unknown} cabecalho
 * @param {string} segredo
 */
export function assinaturaValida(corpo, cabecalho, segredo) {
  if (!Buffer.isBuffer(corpo) || typeof cabecalho !== 'string') {
    return false;
  }

  if (!cabecalho.startsWith(WEBHOOK_WHATSAPP.PREFIXO_ASSINATURA)) {
    return false;
  }

  const recebida = Buffer.from(cabecalho.slice(WEBHOOK_WHATSAPP.PREFIXO_ASSINATURA.length), 'hex');
  const esperada = createHmac('sha256', segredo).update(corpo).digest();

  return recebida.length === esperada.length && timingSafeEqual(recebida, esperada);
}

/**
 * Dois textos iguais, em tempo constante mesmo com tamanhos diferentes
 * (compara os hashes).
 *
 * @param {string} a
 * @param {string} b
 */
function textosIguais(a, b) {
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();

  return timingSafeEqual(hashA, hashB);
}

/**
 * Verificação da assinatura do webhook (GET da Meta): com `hub.mode =
 * subscribe` e `hub.verify_token` igual ao do ambiente, devolve o
 * `hub.challenge` para ecoar; senão `null` (403). Sem token configurado,
 * sempre `null`.
 *
 * @param {Record<string, unknown> | undefined} query
 * @param {string | undefined} tokenEsperado
 * @returns {string | null}
 */
export function desafioDaVerificacao(query, tokenEsperado) {
  if (!tokenEsperado) {
    return null;
  }

  const modo = query?.['hub.mode'];
  const token = query?.['hub.verify_token'];
  const desafio = query?.['hub.challenge'];

  if (modo !== WEBHOOK_WHATSAPP.MODO_VERIFICACAO) {
    return null;
  }

  if (typeof token !== 'string' || typeof desafio !== 'string') {
    return null;
  }

  return textosIguais(token, tokenEsperado) ? desafio : null;
}

/**
 * Os `changes[].value` de `field = messages` de uma notificação da Meta.
 *
 * @param {any} notificacao
 * @returns {object[]}
 */
export function valuesDasMensagens(notificacao) {
  const entradas = Array.isArray(notificacao?.entry) ? notificacao.entry : [];

  return entradas.flatMap((entrada) =>
    (Array.isArray(entrada?.changes) ? entrada.changes : [])
      .filter(
        (mudanca) =>
          mudanca?.field === WEBHOOK_WHATSAPP.CAMPO_MENSAGENS &&
          mudanca.value !== null &&
          typeof mudanca.value === 'object',
      )
      .map((mudanca) => mudanca.value),
  );
}

/** O id do template passa de 2^53 como número: vira texto antes do `JSON.parse`. */
const ID_DE_TEMPLATE_NUMERICO = /("message_template_id"\s*:\s*)(\d+)/g;

/**
 * Os status de template (S1-F02, C10) de uma notificação: `value` com a WABA (`entry[].id`) e a
 * hora do evento (`entry[].time`).
 *
 * @param {any} notificacao
 * @param {number} recebidoEm  usado só se a Meta não mandar `time`
 * @returns {{ wabaId: unknown, eventoEm: unknown, recebidoEm: number, value: object }[]}
 */
export function statusDeTemplates(notificacao, recebidoEm) {
  const entradas = Array.isArray(notificacao?.entry) ? notificacao.entry : [];

  return entradas.flatMap((entrada) =>
    (Array.isArray(entrada?.changes) ? entrada.changes : [])
      .filter(
        (mudanca) =>
          mudanca?.field === CAMPO_DO_STATUS_DE_TEMPLATE &&
          mudanca.value !== null &&
          typeof mudanca.value === 'object',
      )
      .map((mudanca) => ({
        wabaId: entrada.id,
        eventoEm: entrada.time,
        recebidoEm,
        value: mudanca.value,
      })),
  );
}

/**
 * POST do webhook: confere a assinatura, lê o JSON e põe na fila um job por
 * `value` (mensagens, status de template e qualidade do número, S3-D04). Assinatura ausente ou inválida: 401, nada enfileirado. JSON
 * inválido: 400. Outro `object`: nada a fazer. Redis fora: 503 (a Meta
 * reenvia).
 *
 * @param {{ corpo: unknown, assinatura: unknown, segredo: string }} pedido
 * @returns {Promise<{ enfileirados: number }>}
 */
export async function receberNotificacao({ corpo, assinatura, segredo }) {
  if (!assinaturaValida(corpo, assinatura, segredo)) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.WEBHOOK_SIGNATURE_INVALID,
      message: 'Assinatura inválida',
    });
  }

  let notificacao;

  try {
    notificacao = JSON.parse(
      /** @type {Buffer} */ (corpo).toString('utf8').replace(ID_DE_TEMPLATE_NUMERICO, '$1"$2"'),
    );
  } catch {
    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.INVALID_JSON,
      message: 'O corpo da requisição deve conter um JSON válido',
    });
  }

  if (notificacao?.object !== WEBHOOK_WHATSAPP.OBJETO) {
    return { enfileirados: 0 };
  }

  const values = valuesDasMensagens(notificacao);

  const templates = statusDeTemplates(notificacao, Date.now());
  const qualidades = eventosDeQualidade(notificacao, Date.now());

  try {
    await enfileirarEntradas(values);

    if (templates.length > 0) {
      await enfileirarStatusDeTemplates(templates);
    }

    if (qualidades.length > 0) {
      await enfileirarEventosDeQualidade(qualidades);
    }
  } catch {
    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.QUEUE_UNAVAILABLE,
      message: 'Fila de entrada indisponível. Tente de novo.',
    });
  }

  return { enfileirados: values.length + templates.length + qualidades.length };
}

/** Fecha os produtores das filas do atendimento (encerramento do servidor e do worker). */
export function encerrarFilasDoAtendimento() {
  return encerrarFilas();
}
