/**
 * @file Testes unitários do tom e do nome do assistente (S1-G04): padrão, validação e invalidação do cache.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { invalidarContextoDoNegocio } from '../../conhecimento/contexto.publico.js';
import { gravarPersona, lerPersona } from '../adapters/persona.repository.js';
import { definirPersona, obterPersona } from './persona.service.js';

vi.mock('../adapters/persona.repository.js', () => ({
  gravarPersona: vi.fn(),
  lerPersona: vi.fn(),
}));

vi.mock('../../conhecimento/contexto.publico.js', () => ({
  invalidarContextoDoNegocio: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const LIMITE_DO_NOME = 40;
const NOME_NO_LIMITE = 'a'.repeat(LIMITE_DO_NOME);
const NOME_ACIMA_DO_LIMITE = 'a'.repeat(LIMITE_DO_NOME + 1);

beforeEach(() => {
  vi.clearAllMocks();
  lerPersona.mockResolvedValue(null);
  gravarPersona.mockResolvedValue(1);
  invalidarContextoDoNegocio.mockResolvedValue(undefined);
});

describe('obterPersona', () => {
  it('sem linha gravada: nome "Assistente" e tom neutro (padrão do C11)', async () => {
    await expect(obterPersona(TENANT)).resolves.toMatchObject({
      nomeAssistente: 'Assistente',
      tom: 'neutro',
      limiteDoNome: LIMITE_DO_NOME,
      tons: ['formal', 'neutro', 'descontraido'],
    });
  });

  it('com linha gravada: devolve o nome e o tom do banco', async () => {
    lerPersona.mockResolvedValue({ nomeAssistente: 'Luna', tom: 'formal' });

    await expect(obterPersona(TENANT)).resolves.toMatchObject({
      nomeAssistente: 'Luna',
      tom: 'formal',
    });
  });
});

describe('definirPersona', () => {
  it('grava com o usuário como autor, sem espaços nas pontas, e invalida o cache depois do commit', async () => {
    lerPersona.mockResolvedValue({ nomeAssistente: 'Luna', tom: 'formal' });

    const persona = await definirPersona(TENANT, {
      nomeAssistente: '  Luna  ',
      tom: 'formal',
      usuarioId: USUARIO,
    });

    expect(gravarPersona).toHaveBeenCalledWith(TENANT, {
      nomeAssistente: 'Luna',
      tom: 'formal',
      usuarioId: USUARIO,
    });

    expect(invalidarContextoDoNegocio).toHaveBeenCalledWith(TENANT);

    expect(gravarPersona.mock.invocationCallOrder[0]).toBeLessThan(
      invalidarContextoDoNegocio.mock.invocationCallOrder[0],
    );

    expect(persona.nomeAssistente).toBe('Luna');
  });

  it('nome só com espaços: 400 no campo nomeAssistente, nada gravado', async () => {
    const erro = await definirPersona(TENANT, {
      nomeAssistente: '   ',
      tom: 'neutro',
      usuarioId: USUARIO,
    }).catch((e) => e);

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(erro.fields).toHaveProperty('nomeAssistente');
    expect(gravarPersona).not.toHaveBeenCalled();
    expect(invalidarContextoDoNegocio).not.toHaveBeenCalled();
  });

  it('nome acima de 40 caracteres: 400, nada gravado; 40 exatos passa', async () => {
    await expect(
      definirPersona(TENANT, {
        nomeAssistente: NOME_ACIMA_DO_LIMITE,
        tom: 'neutro',
        usuarioId: USUARIO,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    expect(gravarPersona).not.toHaveBeenCalled();

    await definirPersona(TENANT, {
      nomeAssistente: NOME_NO_LIMITE,
      tom: 'neutro',
      usuarioId: USUARIO,
    });

    expect(gravarPersona).toHaveBeenCalledTimes(1);
  });

  it('falha ao gravar: propaga e não invalida o cache', async () => {
    gravarPersona.mockRejectedValue(new Error('banco caiu'));

    await expect(
      definirPersona(TENANT, { nomeAssistente: 'Luna', tom: 'neutro', usuarioId: USUARIO }),
    ).rejects.toThrow('banco caiu');

    expect(invalidarContextoDoNegocio).not.toHaveBeenCalled();
  });
});
