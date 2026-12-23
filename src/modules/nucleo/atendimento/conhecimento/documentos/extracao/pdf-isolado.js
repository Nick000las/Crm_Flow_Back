/**
 * @file Extração do texto de um PDF num processo filho, com prazo, teto de CPU e teto de memória. O
 * arquivo vem de um desconhecido: um PDF feito para travar ou para encher a memória derruba só o filho,
 * nunca o worker que atende todo mundo.
 *
 * O teto de memória é do kernel (`ulimit -d`, RLIMIT_DATA): vale para a memória fora do heap do V8
 * (ArrayBuffers), que o `resourceLimits` de uma thread não limita. O filho roda com `--jitless`: sem
 * código gerado em tempo de execução e sem a reserva de memória do JIT, que contaria no teto.
 */
import { spawn } from 'node:child_process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';

import { ISOLAMENTO_DO_PDF as ISOLAMENTO, MOTIVOS_DE_ERRO } from '../constants.js';
import { ErroDeExtracao } from './erro.js';

const EXTRATOR = fileURLToPath(new URL('./pdf.processo.js', import.meta.url));
const KB_POR_MB = 1024;
const MS_POR_SEGUNDO = 1000;
/** Sem despejo de memória em disco (teria o documento); os valores entram como argumentos. */
const COM_LIMITES = 'ulimit -c 0 && ulimit -t "$1" && ulimit -d "$2" || exit 1; shift 2; exec "$@"';

/**
 * @typedef {{ prazoMs?: number, memoriaMb?: number, heapMb?: number }} LimitesDoFilho
 */

/**
 * @param {Uint8Array} conteudo
 * @param {Required<LimitesDoFilho>} limites
 * @returns {Promise<{ saida: string, venceu: boolean, derrubado: boolean }>}  só depois que o filho
 *   terminou; `derrubado`: um sinal o encerrou (memória, CPU ou tamanho da saída)
 */
function rodarFilho(conteudo, { prazoMs, memoriaMb, heapMb }) {
  return new Promise((resolver, rejeitar) => {
    const filho = spawn(
      '/bin/sh',
      [
        '-c',
        COM_LIMITES,
        'sh',
        String(Math.ceil(prazoMs / MS_POR_SEGUNDO) + 1),
        String(memoriaMb * KB_POR_MB),
        process.execPath,
        '--jitless',
        '--v8-pool-size=0',
        `--max-old-space-size=${heapMb}`,
        EXTRATOR,
      ],
      // Sem as variáveis de ambiente (segredos) do processo e sem repassar o que o filho imprime.
      { env: { UV_THREADPOOL_SIZE: '1' }, stdio: ['pipe', 'ignore', 'ignore', 'pipe'] },
    );
    /** @type {string[]} */
    const pedacos = [];
    let tamanho = 0;
    let venceu = false;
    const prazo = setTimeout(() => {
      venceu = true;
      filho.kill('SIGKILL');
    }, prazoMs);
    const canal = /** @type {import('node:stream').Readable} */ (
      filho.stdio[ISOLAMENTO.DESCRITOR_DA_SAIDA]
    );

    canal.setEncoding('utf8');

    canal.on('data', (/** @type {string} */ pedaco) => {
      tamanho += pedaco.length;

      if (tamanho > ISOLAMENTO.SAIDA_MAXIMA) {
        filho.kill('SIGKILL');
      } else {
        pedacos.push(pedaco);
      }
    });

    canal.on('error', () => {});
    // O filho pode morrer antes de ler tudo (EPIPE): o desfecho vem no `close`.
    filho.stdin?.on('error', () => {});

    filho.once('error', (erro) => {
      clearTimeout(prazo);
      rejeitar(erro);
    });

    filho.once('close', (_codigo, sinal) => {
      clearTimeout(prazo);
      resolver({ saida: pedacos.join(''), venceu, derrubado: sinal !== null });
    });

    filho.stdin?.end(conteudo);
  });
}

/**
 * O texto do PDF, como `extrairTexto`. Lança `ErroDeExtracao` para o que é do arquivo (acima dos
 * limites do filho: `muito_grande`) e outro erro se o processo falhou por conta própria.
 *
 * @param {Uint8Array} conteudo
 * @param {LimitesDoFilho} [limites]
 * @returns {Promise<import('./index.js').TextoExtraido>}
 */
export async function extrairPdfIsolado(conteudo, limites = {}) {
  const { saida, venceu, derrubado } = await rodarFilho(conteudo, {
    prazoMs: ISOLAMENTO.PRAZO_MS,
    memoriaMb: ISOLAMENTO.MEMORIA_MB,
    heapMb: ISOLAMENTO.HEAP_MB,
    ...limites,
  });

  // Morto antes de começar não é culpa do arquivo.
  if (venceu || (derrubado && saida.startsWith(ISOLAMENTO.MARCA_DE_INICIO))) {
    throw new ErroDeExtracao(MOTIVOS_DE_ERRO.MUITO_GRANDE);
  }

  if (derrubado || !saida.startsWith(ISOLAMENTO.MARCA_DE_INICIO)) {
    throw new Error('O processo de extração do PDF não rodou');
  }

  const extracao = JSON.parse(saida.slice(ISOLAMENTO.MARCA_DE_INICIO.length));

  if (extracao.motivo) {
    throw new ErroDeExtracao(extracao.motivo);
  }

  if (!extracao.blocos) {
    throw new Error('A extração do PDF falhou');
  }

  return extracao;
}
