/* eslint-disable no-magic-numbers -- instantes de fixture */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { checarBatimento } from './batimento.js';
import { TEMPOS_STATUS } from './constants.js';

const store = new Map();
let redisFora = false;

// O cache real engole a falha do Redis: a escrita some e a leitura vira miss.
vi.mock('#core/cache/cache.js', () => ({
  cacheGet: vi.fn(async (chave) => (redisFora ? undefined : store.get(chave))),
  cacheSet: vi.fn(async (chave, valor) => {
    if (!redisFora) {
      store.set(chave, valor);
    }
  }),
}));

const AGORA = new Date('2026-12-11T12:00:00Z');

describe('checarBatimento (API na página de status)', () => {
  beforeEach(() => {
    store.clear();
    redisFora = false;
  });

  it('batimento recente: ok, com o atraso do event loop como latência', async () => {
    store.set('status:api:batimento', { em: AGORA.getTime() - 10_000, atrasoMs: 42 });

    expect(await checarBatimento(AGORA)).toEqual({ ok: true, latenciaMs: 42 });
  });

  it('sem batimento com o cache respondendo: a API está fora', async () => {
    store.set('status:api:batimento', {
      em: AGORA.getTime() - TEMPOS_STATUS.BATIMENTO_VALIDADE_MS - 1,
      atrasoMs: 1,
    });

    expect(await checarBatimento(AGORA)).toMatchObject({ ok: false, detalhe: 'sem_batimento' });
  });

  it('cache fora (Redis): inconclusivo, sem acusar a API', async () => {
    redisFora = true;

    expect(await checarBatimento(AGORA)).toEqual({ inconclusivo: true });
  });
});
