/**
 * @file Regras dos textos automáticos (S1-C09): validação, gravação e invalidação do contexto.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invalidarContextoDoNegocio } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  gravarTextosAutomaticos,
  lerTextosAutomaticos,
} from '../adapters/textos-automaticos.repository.js';
import { definirTextosAutomaticos, obterTextosAutomaticos } from './textos-automaticos.service.js';

vi.mock('../adapters/textos-automaticos.repository.js', () => ({
  gravarTextosAutomaticos: vi.fn(),
  lerTextosAutomaticos: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/conhecimento/contexto.publico.js', () => ({
  invalidarContextoDoNegocio: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const TEXTO_MAXIMO = 1_000;
const HORAS_MAXIMO = 23;
const LONGO = 'a'.repeat(TEXTO_MAXIMO + 1);
const HORAS_DEMAIS = HORAS_MAXIMO + 1;
const HORAS = 3;

const corpo = (extra = {}) => ({
  boasVindas: '',
  foraDoHorario: '',
  inatividade: '',
  inatividadeHoras: null,
  usuarioId: 'u1',
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(lerTextosAutomaticos).mockResolvedValue(null);
});

describe('textos automáticos', () => {
  it('sem linha: tudo desligado, com os limites', async () => {
    expect(await obterTextosAutomaticos(TENANT)).toEqual({
      boasVindas: '',
      foraDoHorario: '',
      inatividade: '',
      inatividadeHoras: null,
      atualizadoEm: null,
      limites: { texto: TEXTO_MAXIMO, horasMinimo: 1, horasMaximo: HORAS_MAXIMO },
    });
  });

  it('grava sem espaços das pontas e invalida o contexto', async () => {
    await definirTextosAutomaticos(TENANT, corpo({ boasVindas: '  Olá!  ' }));

    expect(gravarTextosAutomaticos).toHaveBeenCalledWith(TENANT, corpo({ boasVindas: 'Olá!' }));
    expect(invalidarContextoDoNegocio).toHaveBeenCalledWith(TENANT);
  });

  it.each([
    ['texto longo', { boasVindas: LONGO }, 'boasVindas'],
    ['HTML', { foraDoHorario: '<b>oi</b>' }, 'foraDoHorario'],
    [
      'horas fora da faixa',
      { inatividade: 'Tchau', inatividadeHoras: HORAS_DEMAIS },
      'inatividadeHoras',
    ],
    ['texto sem horas', { inatividade: 'Tchau' }, 'inatividadeHoras'],
    ['horas sem texto', { inatividadeHoras: HORAS }, 'inatividade'],
  ])('%s: 400 no campo, sem gravar', async (_caso, extra, campo) => {
    await expect(definirTextosAutomaticos(TENANT, corpo(extra))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { [campo]: expect.any(Array) },
    });

    expect(gravarTextosAutomaticos).not.toHaveBeenCalled();
    expect(invalidarContextoDoNegocio).not.toHaveBeenCalled();
  });
});
