/**
 * @file Testes unitários da espera para juntar as mensagens picadas (S1-C02), com o adapter e o
 * cache mockados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheDel, lerComCache } from '#core/cache/cache.js';

import { gravarEsperaParaAgrupar, lerEsperaParaAgrupar } from '../adapters/espera.repository.js';
import { ESPERA_PARA_AGRUPAR } from '../constants.js';
import { definirEspera, esperaParaAgruparMs, obterEspera } from './espera.service.js';

vi.mock('../adapters/espera.repository.js', () => ({
  gravarEsperaParaAgrupar: vi.fn(),
  lerEsperaParaAgrupar: vi.fn(),
}));

vi.mock('#core/cache/cache.js', () => ({
  cacheDel: vi.fn(),
  lerComCache: vi.fn(async (_chave, _ttl, carregar) => carregar()),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const MS = 1_000;
const QUINZE = 15;
const FORA_DO_LIMITE = 99;
const { PADRAO_SEGUNDOS, MINIMO_SEGUNDOS, MAXIMO_SEGUNDOS } = ESPERA_PARA_AGRUPAR;

beforeEach(() => {
  vi.clearAllMocks();
  lerEsperaParaAgrupar.mockResolvedValue(QUINZE);
});

describe('obterEspera', () => {
  it('devolve a do tenant com o padrão e os limites', async () => {
    expect(await obterEspera(TENANT)).toEqual({
      segundos: QUINZE,
      padrao: PADRAO_SEGUNDOS,
      minimo: MINIMO_SEGUNDOS,
      maximo: MAXIMO_SEGUNDOS,
    });
  });

  it('sem linha (ou valor fora dos limites): o padrão de 8 s', async () => {
    lerEsperaParaAgrupar.mockResolvedValueOnce(null);
    expect((await obterEspera(TENANT)).segundos).toBe(PADRAO_SEGUNDOS);

    lerEsperaParaAgrupar.mockResolvedValueOnce(FORA_DO_LIMITE);
    expect((await obterEspera(TENANT)).segundos).toBe(PADRAO_SEGUNDOS);
  });
});

describe('definirEspera', () => {
  it('grava, apaga o cache depois e devolve o valor novo', async () => {
    const ordem = [];

    gravarEsperaParaAgrupar.mockImplementation(async () => ordem.push('gravar'));
    cacheDel.mockImplementation(async () => ordem.push('cache'));

    const resultado = await definirEspera(TENANT, { segundos: QUINZE, usuarioId: USUARIO });

    expect(gravarEsperaParaAgrupar).toHaveBeenCalledWith(TENANT, {
      segundos: QUINZE,
      usuarioId: USUARIO,
    });

    expect(ordem).toEqual(['gravar', 'cache']);
    expect(cacheDel).toHaveBeenCalledWith(`atendimento:espera-agrupar:${TENANT}`);
    expect(resultado.segundos).toBe(QUINZE);
  });

  it('cache fora não derruba a gravação', async () => {
    cacheDel.mockRejectedValueOnce(new Error('redis fora'));

    await expect(definirEspera(TENANT, { segundos: QUINZE, usuarioId: USUARIO })).resolves.toEqual(
      expect.objectContaining({ segundos: QUINZE }),
    );
  });
});

describe('esperaParaAgruparMs (a fila do bot)', () => {
  it('a do tenant, em milissegundos, pelo cache', async () => {
    expect(await esperaParaAgruparMs(TENANT)).toBe(QUINZE * MS);

    expect(lerComCache).toHaveBeenCalledWith(
      `atendimento:espera-agrupar:${TENANT}`,
      ESPERA_PARA_AGRUPAR.CACHE_SEGUNDOS,
      expect.any(Function),
    );
  });

  it('sem configuração, fora dos limites ou banco fora: 8 s, nunca lança', async () => {
    lerEsperaParaAgrupar.mockResolvedValueOnce(null);
    expect(await esperaParaAgruparMs(TENANT)).toBe(PADRAO_SEGUNDOS * MS);

    lerEsperaParaAgrupar.mockResolvedValueOnce(1);
    expect(await esperaParaAgruparMs(TENANT)).toBe(PADRAO_SEGUNDOS * MS);

    lerEsperaParaAgrupar.mockRejectedValueOnce(new Error('banco fora'));
    expect(await esperaParaAgruparMs(TENANT)).toBe(PADRAO_SEGUNDOS * MS);
  });
});
