/**
 * @file Contador com janela fixa (ex.: falhas de login em 15 minutos), no mesmo molde de `cache.js`: - Com `REDIS_URL`: Redis (`INCR` + `PEXPI…
 */
import { criarConexaoRedis } from '#core/queue/connection.js';

/**
 * Contador com janela fixa (ex.: falhas de login em 15 minutos), no mesmo
 * molde de `cache.js`:
 *
 * - Com `REDIS_URL`: Redis (`INCR` + `PEXPIRE`), então o limite vale pra
 *   todas as instâncias.
 * - Sem `REDIS_URL` (dev/teste): `Map` em memória, por processo.
 *
 * A janela começa no primeiro incremento e não se renova com os seguintes:
 * quando ela passa, a contagem volta a zero. Redis fora do ar não derruba
 * quem chama: o contador cai num `Map` em memória até o Redis voltar (o
 * limite passa a valer por instância nesse intervalo).
 *
 * A chave vai como veio — quem chama escolhe o prefixo e não põe dado
 * pessoal em claro nela.
 */

/** Acima disso, o store em memória varre as chaves vencidas ao incrementar. */
const MAX_CHAVES_SEM_VARREDURA = 10_000;
/** `PTTL` de chave sem expiração. */
const PTTL_SEM_EXPIRACAO = -1;

/**
 * @typedef {object} Contagem
 * @property {number} total  incrementos dentro da janela atual (0 = nenhum)
 * @property {number} restanteMs  quanto falta pra janela passar (0 = sem janela)
 */

/**
 * @typedef {object} ContadorStore
 * @property {(chave: string, janelaMs: number) => Promise<Contagem>} incrementar
 * @property {(chave: string) => Promise<Contagem>} ler
 * @property {(chaves: string[]) => Promise<void>} zerar
 * @property {() => Promise<void>} encerrar
 */

const VAZIO = Object.freeze({ total: 0, restanteMs: 0 });

/** @returns {ContadorStore} */
export function criarContadorMemoria() {
  /** @type {Map<string, { total: number, expiraEm: number }>} */
  const mapa = new Map();

  /** @param {string} chave @param {number} agora */
  function vigente(chave, agora) {
    const item = mapa.get(chave);

    if (!item) {
      return undefined;
    }

    if (item.expiraEm <= agora) {
      mapa.delete(chave);

      return undefined;
    }

    return item;
  }

  /** @param {number} agora */
  function varrerVencidas(agora) {
    for (const [chave, item] of mapa) {
      if (item.expiraEm <= agora) {
        mapa.delete(chave);
      }
    }
  }

  return {
    async incrementar(chave, janelaMs) {
      const agora = Date.now();

      if (mapa.size >= MAX_CHAVES_SEM_VARREDURA) {
        varrerVencidas(agora);
      }

      const item = vigente(chave, agora) ?? { total: 0, expiraEm: agora + janelaMs };

      item.total += 1;
      mapa.set(chave, item);

      return { total: item.total, restanteMs: item.expiraEm - agora };
    },
    async ler(chave) {
      const agora = Date.now();
      const item = vigente(chave, agora);

      return item ? { total: item.total, restanteMs: item.expiraEm - agora } : VAZIO;
    },
    async zerar(chaves) {
      for (const chave of chaves) {
        mapa.delete(chave);
      }
    },
    async encerrar() {
      mapa.clear();
    },
  };
}

/**
 * @param {import('ioredis').Redis} redis
 * @param {ContadorStore} [reserva]  usado enquanto o Redis falha
 * @returns {ContadorStore}
 */
export function criarContadorRedis(redis, reserva = criarContadorMemoria()) {
  let avisou = false;

  // Sem listener, o ioredis trata erro de conexão como exceção não
  // capturada. Um aviso por queda basta.
  redis.on('error', (erro) => {
    if (avisou) {
      return;
    }

    avisou = true;
    console.warn(`[contador] Redis indisponível, contando em memória: ${erro.message}`);
  });

  redis.on('ready', () => {
    avisou = false;
  });

  return {
    async incrementar(chave, janelaMs) {
      try {
        const [[erroIncr, total], [erroTtl, ttl]] = await redis
          .multi()
          .incr(chave)
          .pttl(chave)
          .exec();

        if (erroIncr || erroTtl) {
          throw erroIncr ?? erroTtl;
        }

        // Sem expiração = primeiro incremento da janela (ou um PEXPIRE que
        // não chegou a rodar): abre a janela agora.
        if (ttl === PTTL_SEM_EXPIRACAO) {
          await redis.pexpire(chave, janelaMs);

          return { total, restanteMs: janelaMs };
        }

        return { total, restanteMs: Math.max(ttl, 0) };
      } catch {
        return reserva.incrementar(chave, janelaMs);
      }
    },
    async ler(chave) {
      try {
        const [[erroGet, bruto], [erroTtl, ttl]] = await redis
          .multi()
          .get(chave)
          .pttl(chave)
          .exec();

        if (erroGet || erroTtl) {
          throw erroGet ?? erroTtl;
        }

        if (bruto === null) {
          return VAZIO;
        }

        return { total: Number(bruto), restanteMs: Math.max(ttl, 0) };
      } catch {
        return reserva.ler(chave);
      }
    },
    async zerar(chaves) {
      if (chaves.length === 0) {
        return;
      }

      await reserva.zerar(chaves);

      try {
        await redis.del(...chaves);
      } catch {
        // a janela acaba sozinha no TTL
      }
    },
    async encerrar() {
      await reserva.encerrar();
      redis.disconnect();
    },
  };
}

/** @type {ContadorStore | null} */
let store = null;

/** Store escolhido na primeira chamada, conforme `REDIS_URL`. */
function obterStore() {
  if (!store) {
    store = process.env.REDIS_URL
      ? criarContadorRedis(criarConexaoRedis())
      : criarContadorMemoria();
  }

  return store;
}

/**
 * Soma 1 na chave; o primeiro incremento abre a janela de `janelaMs`.
 *
 * @param {string} chave
 * @param {number} janelaMs
 * @returns {Promise<Contagem>}
 */
export function incrementarContador(chave, janelaMs) {
  return obterStore().incrementar(chave, janelaMs);
}

/**
 * @param {string} chave
 * @returns {Promise<Contagem>}
 */
export function lerContador(chave) {
  return obterStore().ler(chave);
}

/** @param {...string} chaves */
export function zerarContador(...chaves) {
  return obterStore().zerar(chaves);
}

/**
 * Fecha a conexão (no `onClose` do app) e esquece o store — a próxima
 * chamada escolhe de novo conforme `REDIS_URL` (usado também em teste).
 */
export async function encerrarContadores() {
  const atual = store;

  store = null;
  await atual?.encerrar();
}
