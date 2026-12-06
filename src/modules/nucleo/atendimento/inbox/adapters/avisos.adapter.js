/**
 * @file Transporte dos avisos da conversa (C12) entre processos: pub/sub do Redis com
 * `REDIS_URL`; sem ela (testes, um processo só), um barramento em memória do próprio processo.
 * Só move texto; quem monta, valida e decide as salas é o service.
 */
import { EventEmitter } from 'node:events';
import { clearTimeout, setTimeout } from 'node:timers';

import { Redis } from 'ioredis';

import { ENTREGA_DE_AVISOS } from '../constants.js';

/**
 * @typedef {object} OpcoesDoCanal
 * @property {string} [redisUrl]  padrão: `process.env.REDIS_URL`
 * @property {string} [prefixo]   padrão: `process.env.SOCKET_REDIS_PREFIX`
 */

/** Sem Redis, quem publica e quem assina estão no mesmo processo. */
const barramentoLocal = new EventEmitter();

barramentoLocal.setMaxListeners(0);

/** Conexão de publicação, criada no primeiro aviso deste processo. @type {Redis | null} */
let publicador = null;

/** @param {string | undefined} prefixo */
export function nomeDoCanal(prefixo) {
  return `${prefixo || ENTREGA_DE_AVISOS.PREFIXO_PADRAO}${ENTREGA_DE_AVISOS.SUFIXO_DO_CANAL}`;
}

/** @param {string} redisUrl */
function obterPublicador(redisUrl) {
  if (!publicador) {
    publicador = new Redis(redisUrl, {
      connectTimeout: ENTREGA_DE_AVISOS.CONNECT_TIMEOUT_MS,
      maxRetriesPerRequest: 1,
    });

    // A falha aparece na publicação (e vira log de quem avisou); sem ouvinte,
    // o ioredis imprimiria cada erro de reconexão.
    publicador.on('error', () => {});
  }

  return publicador;
}

/**
 * Publica uma mensagem no canal dos avisos. Rejeita se o Redis não aceitar
 * dentro de `TIMEOUT_PUBLICACAO_MS`: o aviso é no máximo uma vez.
 *
 * @param {string} mensagem
 * @param {OpcoesDoCanal} [opcoes]
 * @returns {Promise<void>}
 */
export async function publicarNoCanal(
  mensagem,
  { redisUrl = process.env.REDIS_URL, prefixo = process.env.SOCKET_REDIS_PREFIX } = {},
) {
  const canal = nomeDoCanal(prefixo);

  if (!redisUrl) {
    barramentoLocal.emit(canal, mensagem);

    return;
  }

  let timeout;

  try {
    await Promise.race([
      obterPublicador(redisUrl).publish(canal, mensagem),
      new Promise((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error('Redis não aceitou o aviso a tempo.')),
          ENTREGA_DE_AVISOS.TIMEOUT_PUBLICACAO_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Assina o canal dos avisos. Com Redis, uma conexão própria (modo assinante),
 * que volta a assinar sozinha depois de reconectar.
 *
 * @param {(mensagem: string) => void} aoReceber
 * @param {OpcoesDoCanal & { aoFalhar?: (erro: unknown) => void }} [opcoes]
 * @returns {{ encerrar: () => Promise<void> }}
 */
export function assinarCanal(
  aoReceber,
  {
    redisUrl = process.env.REDIS_URL,
    prefixo = process.env.SOCKET_REDIS_PREFIX,
    aoFalhar = () => {},
  } = {},
) {
  const canal = nomeDoCanal(prefixo);

  if (!redisUrl) {
    barramentoLocal.on(canal, aoReceber);

    return {
      encerrar: async () => {
        barramentoLocal.off(canal, aoReceber);
      },
    };
  }

  const assinante = new Redis(redisUrl, {
    connectTimeout: ENTREGA_DE_AVISOS.CONNECT_TIMEOUT_MS,
    maxRetriesPerRequest: null,
  });

  assinante.on('error', aoFalhar);

  assinante.on('message', (recebidoEm, mensagem) => {
    if (recebidoEm === canal) {
      aoReceber(mensagem);
    }
  });

  assinante.subscribe(canal).catch(aoFalhar);

  return {
    encerrar: async () => {
      assinante.disconnect();
    },
  };
}

/** Fecha a conexão de publicação deste processo (shutdown do HTTP e do worker). */
export async function encerrarPublicador() {
  const atual = publicador;

  publicador = null;
  atual?.disconnect();
}
