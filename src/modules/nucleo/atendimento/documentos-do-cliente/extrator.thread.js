/**
 * @file Thread que extrai o texto de um PDF (`extracao-isolada.js`). Só devolve o texto (já com teto) e
 * o número de páginas, ou o motivo da falha; nunca loga o conteúdo.
 */
import { parentPort, workerData } from 'node:worker_threads';

import { ErroDeExtracao, extrairTexto } from '../conhecimento/documentos/extracao/index.js';

const { conteudo, caracteres } = workerData;

try {
  const { blocos, paginas } = await extrairTexto({ tipo: 'pdf', conteudo });
  const texto = blocos.map((bloco) => bloco.texto).join('\n');

  parentPort?.postMessage({ texto: texto.slice(0, caracteres), paginas });
} catch (erro) {
  parentPort?.postMessage({ motivo: erro instanceof ErroDeExtracao ? erro.motivo : 'falhou' });
}
