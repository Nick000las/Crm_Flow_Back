/**
 * @file Testes unitários da regra das instruções do bot (CFG-04), com o adapter e a invalidação mockados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  invalidarContextoDoNegocio,
  LIMITES_DO_CONTEXTO,
} from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';

import { gravarInstrucoes, lerInstrucoes } from '../adapters/instrucoes.repository.js';
import { definirInstrucoes, obterInstrucoes } from './instrucoes.service.js';

vi.mock('../adapters/instrucoes.repository.js', () => ({
  gravarInstrucoes: vi.fn(),
  lerInstrucoes: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/conhecimento/contexto.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  invalidarContextoDoNegocio: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const TEXTO = 'Seja cordial e não prometa prazo.';

beforeEach(() => {
  vi.clearAllMocks();
  lerInstrucoes.mockResolvedValue(TEXTO);
});

describe('obterInstrucoes', () => {
  it('devolve o texto e o limite do C11', async () => {
    expect(await obterInstrucoes(TENANT)).toEqual({
      instrucoes: TEXTO,
      limite: LIMITES_DO_CONTEXTO.INSTRUCOES,
    });

    expect(lerInstrucoes).toHaveBeenCalledWith(TENANT);
  });
});

describe('definirInstrucoes', () => {
  it('grava, invalida o contexto depois da gravação e devolve o texto novo', async () => {
    const ordem = [];

    gravarInstrucoes.mockImplementation(async () => ordem.push('gravar'));
    invalidarContextoDoNegocio.mockImplementation(async () => ordem.push('invalidar'));

    const resultado = await definirInstrucoes(TENANT, { instrucoes: TEXTO, usuarioId: USUARIO });

    expect(gravarInstrucoes).toHaveBeenCalledWith(TENANT, {
      instrucoes: TEXTO,
      usuarioId: USUARIO,
    });

    expect(ordem).toEqual(['gravar', 'invalidar']);
    expect(invalidarContextoDoNegocio).toHaveBeenCalledWith(TENANT);
    expect(resultado.instrucoes).toBe(TEXTO);
  });

  it('aceita vazio (apaga as instruções)', async () => {
    await definirInstrucoes(TENANT, { instrucoes: '', usuarioId: USUARIO });

    expect(gravarInstrucoes).toHaveBeenCalledWith(TENANT, { instrucoes: '', usuarioId: USUARIO });
  });

  it('recusa HTML e acima do limite sem gravar nem invalidar', async () => {
    await expect(
      definirInstrucoes(TENANT, { instrucoes: '<script>x</script>', usuarioId: USUARIO }),
    ).rejects.toMatchObject({ fields: { instrucoes: expect.anything() } });

    await expect(
      definirInstrucoes(TENANT, {
        instrucoes: 'a'.repeat(LIMITES_DO_CONTEXTO.INSTRUCOES + 1),
        usuarioId: USUARIO,
      }),
    ).rejects.toMatchObject({ fields: { instrucoes: expect.anything() } });

    expect(gravarInstrucoes).not.toHaveBeenCalled();
    expect(invalidarContextoDoNegocio).not.toHaveBeenCalled();
  });
});
