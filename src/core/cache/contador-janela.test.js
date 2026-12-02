import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { criarConexaoRedis } from '#core/queue/connection.js';

import {
  criarContadorMemoria,
  criarContadorRedis,
  encerrarContadores,
  incrementarContador,
  lerContador,
  zerarContador,
} from './contador-janela.js';

vi.mock('#core/queue/connection.js', () => ({ criarConexaoRedis: vi.fn() }));

const JANELA_MS = 60_000;
const METADE_DA_JANELA_MS = 30_000;
const PTTL_SEM_EXPIRACAO = -1;
const PTTL_SEM_CHAVE = -2;

/** Redis falso: só o que o contador usa (multi/incr/pttl/get/pexpire/del). */
function criarRedisFalso() {
  const dados = new Map();
  const ttls = new Map();
  const redis = {
    dados,
    ttls,
    on: vi.fn(),
    pexpire: vi.fn(async (chave, ms) => ttls.set(chave, ms)),
    del: vi.fn(async (...chaves) => chaves.forEach((chave) => dados.delete(chave))),
    disconnect: vi.fn(),
    multi: vi.fn(() => {
      const comandos = [];
      const fila = {
        incr(chave) {
          comandos.push(() => {
            const total = Number(dados.get(chave) ?? 0) + 1;

            dados.set(chave, String(total));

            return total;
          });

          return fila;
        },
        get(chave) {
          comandos.push(() => dados.get(chave) ?? null);

          return fila;
        },
        pttl(chave) {
          comandos.push(() => {
            if (!dados.has(chave)) {
              return PTTL_SEM_CHAVE;
            }

            return ttls.get(chave) ?? PTTL_SEM_EXPIRACAO;
          });

          return fila;
        },
        exec: vi.fn(async () => comandos.map((comando) => [null, comando()])),
      };

      return fila;
    }),
  };

  return redis;
}

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await encerrarContadores();
});

describe('contador em memória', () => {
  beforeEach(() => vi.useFakeTimers());

  it('incrementa dentro da janela e informa quanto falta', async () => {
    const contador = criarContadorMemoria();

    await expect(contador.incrementar('k', JANELA_MS)).resolves.toEqual({
      total: 1,
      restanteMs: JANELA_MS,
    });

    vi.advanceTimersByTime(METADE_DA_JANELA_MS);

    const segunda = await contador.incrementar('k', JANELA_MS);

    expect(segunda.total).toBe(['primeira', 'segunda'].length);
    // A janela não se renova com o incremento seguinte.
    expect(segunda.restanteMs).toBe(JANELA_MS - METADE_DA_JANELA_MS);
    await expect(contador.ler('k')).resolves.toEqual(segunda);
  });

  it('expira quando a janela passa e recomeça do zero', async () => {
    const contador = criarContadorMemoria();

    await contador.incrementar('k', JANELA_MS);
    await contador.incrementar('k', JANELA_MS);

    vi.advanceTimersByTime(JANELA_MS);

    await expect(contador.ler('k')).resolves.toEqual({ total: 0, restanteMs: 0 });

    await expect(contador.incrementar('k', JANELA_MS)).resolves.toEqual({
      total: 1,
      restanteMs: JANELA_MS,
    });
  });

  it('zerar apaga só as chaves pedidas', async () => {
    const contador = criarContadorMemoria();

    await contador.incrementar('a', JANELA_MS);
    await contador.incrementar('b', JANELA_MS);

    await contador.zerar(['a']);

    await expect(contador.ler('a')).resolves.toEqual({ total: 0, restanteMs: 0 });
    await expect(contador.ler('b')).resolves.toMatchObject({ total: 1 });
  });
});

describe('contador Redis', () => {
  it('usa INCR e abre a janela com PEXPIRE só no primeiro incremento', async () => {
    const redis = criarRedisFalso();
    const contador = criarContadorRedis(redis);

    await expect(contador.incrementar('auth:falhas:x', JANELA_MS)).resolves.toEqual({
      total: 1,
      restanteMs: JANELA_MS,
    });

    await expect(contador.incrementar('auth:falhas:x', JANELA_MS)).resolves.toMatchObject({
      total: ['primeira', 'segunda'].length,
    });

    expect(redis.pexpire).toHaveBeenCalledTimes(1);
    expect(redis.pexpire).toHaveBeenCalledWith('auth:falhas:x', JANELA_MS);

    await expect(contador.ler('auth:falhas:x')).resolves.toMatchObject({
      total: ['primeira', 'segunda'].length,
    });

    await contador.zerar(['auth:falhas:x']);
    expect(redis.del).toHaveBeenCalledWith('auth:falhas:x');
    await expect(contador.ler('auth:falhas:x')).resolves.toEqual({ total: 0, restanteMs: 0 });
  });

  it('Redis fora do ar cai no contador em memória, sem lançar', async () => {
    const redis = criarRedisFalso();

    redis.multi.mockImplementation(() => {
      throw new Error('ECONNREFUSED');
    });

    redis.del.mockRejectedValue(new Error('ECONNREFUSED'));

    const contador = criarContadorRedis(redis);

    await contador.incrementar('k', JANELA_MS);

    await expect(contador.incrementar('k', JANELA_MS)).resolves.toMatchObject({
      total: ['primeira', 'segunda'].length,
    });

    await expect(contador.ler('k')).resolves.toMatchObject({
      total: ['primeira', 'segunda'].length,
    });

    await expect(contador.zerar(['k'])).resolves.toBeUndefined();
    await expect(contador.ler('k')).resolves.toEqual({ total: 0, restanteMs: 0 });
  });

  it('registra listener de erro (senão o ioredis derruba o processo)', () => {
    const redis = criarRedisFalso();

    criarContadorRedis(redis);
    expect(redis.on).toHaveBeenCalledWith('error', expect.any(Function));
  });
});

describe('escolha do store', () => {
  it('sem REDIS_URL usa memória e não abre conexão', async () => {
    vi.stubEnv('REDIS_URL', '');
    await incrementarContador('k', JANELA_MS);
    await expect(lerContador('k')).resolves.toMatchObject({ total: 1 });
    await zerarContador('k');
    await expect(lerContador('k')).resolves.toMatchObject({ total: 0 });
    expect(criarConexaoRedis).not.toHaveBeenCalled();
  });

  it('com REDIS_URL usa o Redis e desconecta ao encerrar', async () => {
    vi.stubEnv('REDIS_URL', 'redis://localhost:6379');

    const redis = criarRedisFalso();

    criarConexaoRedis.mockReturnValue(redis);

    await incrementarContador('k', JANELA_MS);
    expect(redis.multi).toHaveBeenCalled();

    await encerrarContadores();
    expect(redis.disconnect).toHaveBeenCalled();
  });
});
