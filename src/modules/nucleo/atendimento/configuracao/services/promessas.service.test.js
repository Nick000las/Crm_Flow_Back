/**
 * @file Testes unitários das promessas proibidas do dono (S1-C07), com os adapters e a
 * invalidação do contexto mockados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LIMITES_DAS_PROMESSAS_DO_DONO,
  PROMESSAS_PROIBIDAS_PADRAO,
} from '#modules/nucleo/atendimento/bot/regras/constants.js';
import { invalidarContextoDoNegocio } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { lerInstrucoes } from '../adapters/instrucoes.repository.js';
import {
  lerPromessasProibidas,
  substituirPromessasProibidas,
} from '../adapters/promessas.repository.js';
import { definirPromessas, obterPromessas } from './promessas.service.js';

vi.mock('../adapters/promessas.repository.js', () => ({
  lerPromessasProibidas: vi.fn(),
  substituirPromessasProibidas: vi.fn(),
}));

vi.mock('../adapters/instrucoes.repository.js', () => ({ lerInstrucoes: vi.fn() }));

vi.mock('#modules/nucleo/atendimento/conhecimento/contexto.publico.js', () => ({
  invalidarContextoDoNegocio: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';

beforeEach(() => {
  vi.clearAllMocks();
  lerPromessasProibidas.mockResolvedValue(['frete grátis']);
  lerInstrucoes.mockResolvedValue('Seja cordial.\nNão prometa: brinde, parcelamento.');
});

describe('obterPromessas', () => {
  it('a lista do dono, a padrão, os termos das instruções e os limites', async () => {
    const resposta = await obterPromessas(TENANT);

    expect(resposta.promessas).toEqual(['frete grátis']);
    expect(resposta.dasInstrucoes).toEqual(['brinde', 'parcelamento']);
    expect(resposta.padrao).toHaveLength(PROMESSAS_PROIBIDAS_PADRAO.length);

    expect(resposta.padrao[0]).toEqual({
      codigo: PROMESSAS_PROIBIDAS_PADRAO[0].codigo,
      descricao: PROMESSAS_PROIBIDAS_PADRAO[0].descricao,
    });

    expect(resposta.limites).toEqual({
      itens: LIMITES_DAS_PROMESSAS_DO_DONO.TERMOS,
      caracteresMin: LIMITES_DAS_PROMESSAS_DO_DONO.CARACTERES_MIN,
      caracteresMax: LIMITES_DAS_PROMESSAS_DO_DONO.CARACTERES_MAX,
    });
  });
});

describe('definirPromessas', () => {
  it('substitui a lista e invalida o contexto depois de gravar', async () => {
    const ordem = [];

    substituirPromessasProibidas.mockImplementation(async () => ordem.push('gravar'));
    invalidarContextoDoNegocio.mockImplementation(async () => ordem.push('invalidar'));

    await definirPromessas(TENANT, { promessas: ['brinde'], usuarioId: USUARIO });

    expect(substituirPromessasProibidas).toHaveBeenCalledWith(TENANT, {
      promessas: ['brinde'],
      usuarioId: USUARIO,
    });

    expect(ordem).toEqual(['gravar', 'invalidar']);
  });

  it('repetido sem diferenciar maiúscula e acento → 400, sem gravar', async () => {
    await expect(
      definirPromessas(TENANT, { promessas: ['Frete grátis', 'frete gratis'], usuarioId: USUARIO }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    expect(substituirPromessasProibidas).not.toHaveBeenCalled();
    expect(invalidarContextoDoNegocio).not.toHaveBeenCalled();
  });

  it('lista vazia apaga', async () => {
    await definirPromessas(TENANT, { promessas: [], usuarioId: USUARIO });

    expect(substituirPromessasProibidas).toHaveBeenCalledWith(TENANT, {
      promessas: [],
      usuarioId: USUARIO,
    });
  });
});
