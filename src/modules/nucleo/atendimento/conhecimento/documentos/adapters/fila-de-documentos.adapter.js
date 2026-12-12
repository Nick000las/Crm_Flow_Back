/**
 * @file ADAPTER: produtor da fila BullMQ do processamento dos documentos da base de
 * conhecimento (`atendimento-conhecimento-documentos`); o consumidor é o worker do atendimento.
 */
import { clearTimeout, setTimeout } from 'node:timers';

import { Queue } from 'bullmq';

import { criarConexaoRedis } from '#core/queue/connection.js';

import { FILA_DE_DOCUMENTOS } from '../constants.js';

/**
 * Criada sob demanda: sem `REDIS_URL` o servidor sobe e só o enfileirar falha (o documento
 * fica `erro` com `fila_indisponivel`, e o dono reprocessa). O job leva só ids e a versão.
 */

/** @type {Queue | null} */
let fila = null;

function obterFila() {
  if (!fila) {
    fila = new Queue(FILA_DE_DOCUMENTOS.NOME, { connection: criarConexaoRedis() });
    // Sem listener, erro de conexão derruba o processo; a falha chega por quem enfileira.
    fila.on('error', () => {});
  }

  return fila;
}

/**
 * Um job por documento e versão (`jobId` = `doc_<tenant>_<documento>_v<versao>`): a mesma
 * versão não entra duas vezes enquanto o job existe.
 *
 * @param {{ tenantId: string, documentoId: string, versao: number }} dados
 */
export async function enfileirarDocumento({ tenantId, documentoId, versao }) {
  let timeout;
  const limite = new Promise((_, rejeitar) => {
    timeout = setTimeout(
      () => rejeitar(new Error('Tempo esgotado ao enfileirar')),
      FILA_DE_DOCUMENTOS.TIMEOUT_ENFILEIRAR_MS,
    );
  });

  try {
    await Promise.race([
      obterFila().add(
        FILA_DE_DOCUMENTOS.JOB,
        { tenantId, documentoId, versao },
        {
          jobId: `${FILA_DE_DOCUMENTOS.PREFIXO_DO_JOB}${tenantId}_${documentoId}_v${versao}`,
          attempts: FILA_DE_DOCUMENTOS.TENTATIVAS,
          backoff: { type: 'exponential', delay: FILA_DE_DOCUMENTOS.ESPERA_INICIAL_MS },
          removeOnComplete: { count: FILA_DE_DOCUMENTOS.MANTER_CONCLUIDOS },
          removeOnFail: { count: FILA_DE_DOCUMENTOS.MANTER_FALHOS },
        },
      ),
      limite,
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

/** Fecha a conexão do produtor (encerramento do servidor). */
export async function encerrarFilaDeDocumentos() {
  const aberta = fila;

  fila = null;
  await aberta?.close();
}
