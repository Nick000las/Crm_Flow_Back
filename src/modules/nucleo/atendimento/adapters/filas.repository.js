/**
 * @file Adapter das filas BullMQ do módulo de atendimento.
 */
import { createHash } from 'node:crypto';
import { clearTimeout, setTimeout } from 'node:timers';

import { Queue } from 'bullmq';

import { criarConexaoRedis } from '#core/queue/connection.js';

import { FILA_DO_BOT } from '../bot/constants.js';
import { FILA_DE_ENTRADA, FILA_DE_MIDIA } from '../constants.js';
import { FILA_DE_LEITURA_DE_DOCUMENTO } from '../documentos-do-cliente/constants.js';
import { FILA_DE_ENVIO } from '../envio/constants.js';
import { FILA_DE_LEITURA_DE_IMAGEM } from '../imagens/constants.js';
import { JOB_DA_QUALIDADE_DO_NUMERO } from '../qualidade/constants.js';
import { JOB_DO_STATUS_DE_TEMPLATE } from '../templates/constants.js';
import { FILA_DE_TRANSCRICAO } from '../transcricao/constants.js';

/**
 * ADAPTER: produtores das filas do atendimento. O consumidor é
 * `src/workers/atendimento.worker.js`.
 *
 * - `atendimento-entrada`: o servidor HTTP põe aqui o que o webhook recebe.
 * - `atendimento-midia`: o worker de entrada põe aqui a mídia a baixar.
 * - `atendimento-envio`: o serviço de envio põe aqui cada mensagem de saída
 *   já gravada `pendente` (S1-A03).
 *
 * Criadas sob demanda, como as do CRM: sem `REDIS_URL` o servidor sobe
 * normal e só o enfileirar falha (o webhook responde 503 e a Meta reenvia).
 */

/** @type {Map<string, Queue>} */
const filas = new Map();

/** @param {string} nome */
function obterFila(nome) {
  let fila = filas.get(nome);

  if (!fila) {
    fila = new Queue(nome, { connection: criarConexaoRedis() });
    // Sem listener, erro de conexão derruba o processo; a falha chega por quem enfileira.
    fila.on('error', () => {});
    filas.set(nome, fila);
  }

  return fila;
}

/**
 * Espera a promessa até `limiteMs`; passou, rejeita (Redis fora não segura o pedido).
 *
 * @template T
 * @param {Promise<T>} promessa
 * @param {number} limiteMs
 * @returns {Promise<T>}
 */
async function comLimite(promessa, limiteMs) {
  let timeout;
  const limite = new Promise((_, rejeitar) => {
    timeout = setTimeout(() => rejeitar(new Error('Tempo esgotado ao enfileirar')), limiteMs);
  });

  try {
    return /** @type {T} */ (await Promise.race([promessa, limite]));
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Um job por `value` (o `changes[].value` da Meta). O processamento é
 * idempotente pelo id da mensagem, então o job pode repetir à vontade.
 *
 * @param {object[]} values
 */
export async function enfileirarEntradas(values) {
  if (values.length === 0) {
    return;
  }

  await comLimite(
    obterFila(FILA_DE_ENTRADA.NOME).addBulk(
      values.map((value) => ({
        name: FILA_DE_ENTRADA.JOB,
        data: { value },
        opts: {
          attempts: FILA_DE_ENTRADA.TENTATIVAS,
          backoff: { type: 'exponential', delay: FILA_DE_ENTRADA.ESPERA_INICIAL_MS },
          removeOnComplete: { count: FILA_DE_ENTRADA.MANTER_CONCLUIDOS },
          removeOnFail: { count: FILA_DE_ENTRADA.MANTER_FALHOS },
        },
      })),
    ),
    FILA_DE_ENTRADA.TIMEOUT_ENFILEIRAR_MS,
  );
}

/**
 * Status de template (S1-F02): job próprio na mesma fila de entrada. Aplicar é idempotente.
 *
 * @param {object[]} itens  ver `statusDeTemplates`
 */
export async function enfileirarStatusDeTemplates(itens) {
  await comLimite(
    obterFila(FILA_DE_ENTRADA.NOME).addBulk(
      itens.map((data) => ({
        name: JOB_DO_STATUS_DE_TEMPLATE,
        data,
        opts: {
          attempts: FILA_DE_ENTRADA.TENTATIVAS,
          backoff: { type: 'exponential', delay: FILA_DE_ENTRADA.ESPERA_INICIAL_MS },
          removeOnComplete: { count: FILA_DE_ENTRADA.MANTER_CONCLUIDOS },
          removeOnFail: { count: FILA_DE_ENTRADA.MANTER_FALHOS },
        },
      })),
    ),
    FILA_DE_ENTRADA.TIMEOUT_ENFILEIRAR_MS,
  );
}

/**
 * Qualidade do número (S3-D04, `phone_number_quality_update`): job próprio na fila de entrada.
 * `jobId` = hash do evento: o mesmo evento repetido pela Meta não entra duas vezes enquanto o job
 * existe (e, se entrar, aplicar é idempotente).
 *
 * @param {{ wabaId: unknown, eventoEm: unknown, recebidoEm: number, value: object }[]} itens
 */
export async function enfileirarEventosDeQualidade(itens) {
  await comLimite(
    obterFila(FILA_DE_ENTRADA.NOME).addBulk(
      itens.map((data) => ({
        name: JOB_DA_QUALIDADE_DO_NUMERO,
        data,
        opts: {
          jobId: `qualidade_${createHash('sha256')
            .update(JSON.stringify([data.wabaId, data.eventoEm, data.value]))
            .digest('hex')}`,
          attempts: FILA_DE_ENTRADA.TENTATIVAS,
          backoff: { type: 'exponential', delay: FILA_DE_ENTRADA.ESPERA_INICIAL_MS },
          removeOnComplete: { count: FILA_DE_ENTRADA.MANTER_CONCLUIDOS },
          removeOnFail: { count: FILA_DE_ENTRADA.MANTER_FALHOS },
        },
      })),
    ),
    FILA_DE_ENTRADA.TIMEOUT_ENFILEIRAR_MS,
  );
}

/**
 * Download da mídia de uma mensagem. `jobId` = tenant_mensagem: a mesma
 * mensagem não entra duas vezes enquanto o job existe (sem `:`, que o BullMQ
 * marca para proibir).
 *
 * @param {{ tenantId: string, canalId: string, mensagemId: string, mediaId: string, mime: string | null }} dados
 */
export async function enfileirarMidia(dados) {
  await comLimite(
    obterFila(FILA_DE_MIDIA.NOME).add(FILA_DE_MIDIA.JOB, dados, {
      jobId: `${dados.tenantId}_${dados.mensagemId}`,
      attempts: FILA_DE_MIDIA.TENTATIVAS,
      backoff: { type: 'exponential', delay: FILA_DE_MIDIA.ESPERA_INICIAL_MS },
      removeOnComplete: { count: FILA_DE_MIDIA.MANTER_CONCLUIDOS },
      removeOnFail: { count: FILA_DE_MIDIA.MANTER_FALHOS },
    }),
    FILA_DE_ENTRADA.TIMEOUT_ENFILEIRAR_MS,
  );
}

/**
 * Envio de uma mensagem de saída já gravada (S1-A03, regra 1 do C9). O job
 * leva só `{ tenantId, mensagemId }`; `jobId` = `envio_<mensagemId>`: a mesma
 * mensagem não entra duas vezes enquanto o job existe. A espera entre as
 * tentativas é calculada pelo worker (`backoff` do tipo `envio`).
 *
 * @param {{ tenantId: string, mensagemId: string }} dados
 */
export async function enfileirarEnvio({ tenantId, mensagemId }) {
  await comLimite(
    obterFila(FILA_DE_ENVIO.NOME).add(
      FILA_DE_ENVIO.JOB,
      { tenantId, mensagemId },
      {
        jobId: `${FILA_DE_ENVIO.PREFIXO_DO_JOB}${mensagemId}`,
        attempts: FILA_DE_ENVIO.TENTATIVAS,
        backoff: { type: FILA_DE_ENVIO.TIPO_DA_ESPERA },
        removeOnComplete: { count: FILA_DE_ENVIO.MANTER_CONCLUIDOS },
        removeOnFail: { count: FILA_DE_ENVIO.MANTER_FALHOS },
      },
    ),
    FILA_DE_ENVIO.TIMEOUT_ENFILEIRAR_MS,
  );
}

/**
 * Transcrição do áudio de uma mensagem. `jobId` = tenant_mensagem: a mesma
 * mensagem não entra duas vezes enquanto o job existe; se já tem texto, o
 * job não refaz.
 *
 * @param {{ tenantId: string, mensagemId: string }} dados
 */
export async function enfileirarTranscricao({ tenantId, mensagemId }) {
  await comLimite(
    obterFila(FILA_DE_TRANSCRICAO.NOME).add(
      FILA_DE_TRANSCRICAO.JOB,
      { tenantId, mensagemId },
      {
        jobId: `${tenantId}_${mensagemId}`,
        attempts: FILA_DE_TRANSCRICAO.TENTATIVAS,
        backoff: { type: 'exponential', delay: FILA_DE_TRANSCRICAO.ESPERA_INICIAL_MS },
        removeOnComplete: { count: FILA_DE_TRANSCRICAO.MANTER_CONCLUIDOS },
        removeOnFail: { count: FILA_DE_TRANSCRICAO.MANTER_FALHOS },
      },
    ),
    FILA_DE_ENTRADA.TIMEOUT_ENFILEIRAR_MS,
  );
}

/**
 * Leitura da imagem de uma mensagem recebida (S2-D05). `jobId` = tenant_mensagem: a mesma mensagem
 * não entra duas vezes enquanto o job existe; se já tem leitura, o job não refaz. O job confere a
 * chave do tenant (padrão desligada) antes de gastar.
 *
 * @param {{ tenantId: string, mensagemId: string }} dados
 */
export async function enfileirarLeituraDeImagem({ tenantId, mensagemId }) {
  await comLimite(
    obterFila(FILA_DE_LEITURA_DE_IMAGEM.NOME).add(
      FILA_DE_LEITURA_DE_IMAGEM.JOB,
      { tenantId, mensagemId },
      {
        jobId: `${tenantId}_${mensagemId}`,
        attempts: FILA_DE_LEITURA_DE_IMAGEM.TENTATIVAS,
        backoff: { type: 'exponential', delay: FILA_DE_LEITURA_DE_IMAGEM.ESPERA_INICIAL_MS },
        removeOnComplete: { count: FILA_DE_LEITURA_DE_IMAGEM.MANTER_CONCLUIDOS },
        removeOnFail: { count: FILA_DE_LEITURA_DE_IMAGEM.MANTER_FALHOS },
      },
    ),
    FILA_DE_ENTRADA.TIMEOUT_ENFILEIRAR_MS,
  );
}

/**
 * Leitura do documento de uma mensagem recebida (S3-F04), em fila própria. `jobId` = tenant_mensagem: a mesma mensagem
 * não entra duas vezes enquanto o job existe; se já tem leitura, o job não refaz. O job confere a
 * chave do tenant (padrão desligada).
 *
 * @param {{ tenantId: string, mensagemId: string }} dados
 */
export async function enfileirarLeituraDeDocumento({ tenantId, mensagemId }) {
  await comLimite(
    obterFila(FILA_DE_LEITURA_DE_DOCUMENTO.NOME).add(
      FILA_DE_LEITURA_DE_DOCUMENTO.JOB,
      { tenantId, mensagemId },
      {
        jobId: `${tenantId}_${mensagemId}`,
        attempts: FILA_DE_LEITURA_DE_DOCUMENTO.TENTATIVAS,
        backoff: { type: 'exponential', delay: FILA_DE_LEITURA_DE_DOCUMENTO.ESPERA_INICIAL_MS },
        removeOnComplete: { count: FILA_DE_LEITURA_DE_DOCUMENTO.MANTER_CONCLUIDOS },
        removeOnFail: { count: FILA_DE_LEITURA_DE_DOCUMENTO.MANTER_FALHOS },
      },
    ),
    FILA_DE_ENTRADA.TIMEOUT_ENFILEIRAR_MS,
  );
}

/**
 * Rodada do bot de uma mensagem recebida (S1-C01). `jobId` = `bot_<tenant>_<mensagem>`: a
 * mesma mensagem não entra duas vezes enquanto o job existe; e, se entrar, a rodada no banco
 * (`rodadas_bot`, chave na mensagem) impede a segunda resposta. O job espera `esperaMs` (a
 * configuração do tenant, S1-C02; sem ela, `ESPERA_PARA_AGRUPAR_MS`) para juntar as mensagens
 * picadas.
 *
 * O pedido da transcrição pronta (`aposTranscricao`) tem outro `jobId`: o job da entrada, já
 * concluído (e ignorado por falta de texto), ainda existe no Redis e o BullMQ descartaria um
 * pedido com o mesmo id.
 *
 * A rodada adiada à espera da transcrição (`adiamento`, R-27) também tem `jobId` próprio
 * (`_aguarda_<n>`) e leva o número no job, para a rodada saber quantas vezes já esperou.
 *
 * @param {{ tenantId: string, mensagemId: string, aposTranscricao?: boolean, esperaMs?: number,
 *   adiamento?: number }} dados
 */
export async function enfileirarRodadaDoBot({
  tenantId,
  mensagemId,
  aposTranscricao,
  esperaMs,
  adiamento,
}) {
  const adiada = Number.isInteger(adiamento) && /** @type {number} */ (adiamento) > 0;
  const sufixo = adiada
    ? `${FILA_DO_BOT.SUFIXO_DA_ESPERA}${adiamento}`
    : aposTranscricao
      ? FILA_DO_BOT.SUFIXO_DA_TRANSCRICAO
      : '';

  await comLimite(
    obterFila(FILA_DO_BOT.NOME).add(
      FILA_DO_BOT.JOB,
      adiada ? { tenantId, mensagemId, adiamento } : { tenantId, mensagemId },
      {
        jobId: `${FILA_DO_BOT.PREFIXO_DO_JOB}${tenantId}_${mensagemId}${sufixo}`,
        delay: esperaMs ?? FILA_DO_BOT.ESPERA_PARA_AGRUPAR_MS,
        attempts: FILA_DO_BOT.TENTATIVAS,
        backoff: { type: 'exponential', delay: FILA_DO_BOT.ESPERA_INICIAL_MS },
        removeOnComplete: { count: FILA_DO_BOT.MANTER_CONCLUIDOS },
        removeOnFail: { count: FILA_DO_BOT.MANTER_FALHOS },
      },
    ),
    FILA_DO_BOT.TIMEOUT_ENFILEIRAR_MS,
  );
}

/** Fecha as conexões dos produtores (encerramento do servidor ou do worker). */
export async function encerrarFilas() {
  const abertas = [...filas.values()];

  filas.clear();
  await Promise.all(abertas.map((fila) => fila.close()));
}
