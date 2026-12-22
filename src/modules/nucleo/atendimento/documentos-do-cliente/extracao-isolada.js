/**
 * @file Extração do texto de um PDF numa thread à parte, com prazo e teto de memória. O arquivo vem de
 * um desconhecido: um PDF feito para travar derruba só a thread, nunca o worker que atende todo mundo.
 */
import { clearTimeout, setTimeout } from 'node:timers';
import { Worker } from 'node:worker_threads';

import { MOTIVOS_DE_ERRO } from '../conhecimento/documentos/constants.js';
import {
  ISOLAMENTO_DA_EXTRACAO,
  LIMITES_DA_LEITURA_DE_DOCUMENTO as LIMITES,
  MOTIVOS_DO_DOCUMENTO,
} from './constants.js';

const THREAD = new URL('./extrator.thread.js', import.meta.url);

/**
 * @typedef {{ texto: string, paginas: number } | { motivo: string }} Extracao
 */

/**
 * @param {Uint8Array} conteudo
 * @param {{ prazoMs?: number, memoriaMb?: number }} [opcoes]  só nos testes
 * @returns {Promise<Extracao>}
 */
export async function extrairPdfIsolado(
  conteudo,
  { prazoMs = ISOLAMENTO_DA_EXTRACAO.PRAZO_MS, memoriaMb = ISOLAMENTO_DA_EXTRACAO.MEMORIA_MB } = {},
) {
  const thread = new Worker(THREAD, {
    // Um caractere a mais que o teto, para quem lê saber que houve corte.
    workerData: { conteudo, caracteres: LIMITES.CARACTERES_BRUTOS + 1 },
    // Sem as variáveis de ambiente (segredos) do processo.
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: memoriaMb },
  });
  let prazo;

  try {
    const extracao = /** @type {Extracao} */ (
      await new Promise((resolver) => {
        const grande = () => resolver({ motivo: MOTIVOS_DO_DOCUMENTO.GRANDE_DEMAIS });

        prazo = setTimeout(grande, prazoMs);
        thread.once('message', resolver);

        thread.once('error', (/** @type {{ code?: string }} */ erro) =>
          erro?.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? grande()
            : resolver({ motivo: MOTIVOS_DO_DOCUMENTO.FALHOU }),
        );

        thread.once('exit', () => resolver({ motivo: MOTIVOS_DO_DOCUMENTO.FALHOU }));
      })
    );

    if ('motivo' in extracao) {
      return extracao.motivo === MOTIVOS_DE_ERRO.MUITO_GRANDE
        ? { motivo: MOTIVOS_DO_DOCUMENTO.GRANDE_DEMAIS }
        : extracao;
    }

    return extracao.paginas > LIMITES.PAGINAS
      ? { motivo: MOTIVOS_DO_DOCUMENTO.GRANDE_DEMAIS }
      : extracao;
  } finally {
    clearTimeout(prazo);
    await thread.terminate();
  }
}
