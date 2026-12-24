/* eslint-disable no-magic-numbers -- valores literais nos casos */
/**
 * @file Testes de "Mover negócios para…" (S2-009), com repositories e o service de oportunidade
 * simulados: recusas antes de mexer, falha por item e contagem dos ignorados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarIdsAtivosDaEtapa,
  buscarOportunidade,
  contarOportunidadesPorEtapa,
} from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import { CATEGORIAS_STATUS } from '../constants.js';
import { moverNegociosDaEtapa } from './mover-negocios.service.js';
import { mudarStatusDaOportunidade } from './oportunidades.service.js';

vi.mock('../adapters/crm-oportunidades.repository.js', () => ({
  buscarIdsAtivosDaEtapa: vi.fn(),
  buscarOportunidade: vi.fn(),
  contarOportunidadesPorEtapa: vi.fn(),
}));

vi.mock('../adapters/crm-options.repository.js', () => ({ buscarStatusDoPipeline: vi.fn() }));
vi.mock('../adapters/crm-pipelines.repository.js', () => ({ buscarPipelines: vi.fn() }));
vi.mock('./oportunidades.service.js', () => ({ mudarStatusDaOportunidade: vi.fn() }));

const etapa = (id, extra = {}) => ({
  id,
  key: `k-${id}`,
  label: id,
  ativo: true,
  category: CATEGORIAS_STATUS.ABERTO,
  ...extra,
});
const PEDIDO = { pipelineId: 'p', opcaoId: 'a', destinoOpcaoId: 'b' };

beforeEach(() => {
  vi.resetAllMocks();
  buscarPipelines.mockResolvedValue([{ id: 'p' }]);

  buscarStatusDoPipeline.mockResolvedValue([
    etapa('a'),
    etapa('b'),
    etapa('off', { ativo: false }),
    etapa('perdido', { category: CATEGORIAS_STATUS.PERDIDO }),
  ]);

  contarOportunidadesPorEtapa.mockResolvedValue(new Map([['k-a', { foraDoQuadro: 2 }]]));
  buscarIdsAtivosDaEtapa.mockResolvedValueOnce(['o1', 'o2', 'o3']).mockResolvedValue([]);
});

describe('moverNegociosDaEtapa: recusas antes de mover', () => {
  it.each([
    ['funil inexistente', { pipelineId: 'x' }, ERROR_CODES.RESOURCE_NOT_FOUND],
    ['etapa de origem fora do funil', { opcaoId: 'x' }, ERROR_CODES.RESOURCE_NOT_FOUND],
    ['destino fora do funil', { destinoOpcaoId: 'x' }, ERROR_CODES.VALIDATION_ERROR],
    ['destino igual à origem', { destinoOpcaoId: 'a' }, ERROR_CODES.VALIDATION_ERROR],
    ['destino desativado', { destinoOpcaoId: 'off' }, ERROR_CODES.VALIDATION_ERROR],
    ['perdido sem motivo', { destinoOpcaoId: 'perdido' }, ERROR_CODES.VALIDATION_ERROR],
  ])('%s', async (_, troca, code) => {
    await expect(moverNegociosDaEtapa('t', { ...PEDIDO, ...troca }, 'u')).rejects.toMatchObject({
      code,
    });

    expect(mudarStatusDaOportunidade).not.toHaveBeenCalled();
  });
});

describe('moverNegociosDaEtapa: movimento', () => {
  it('move um a um exigindo a etapa de origem e soma os arquivados em ignorados', async () => {
    const resultado = await moverNegociosDaEtapa(
      't',
      { ...PEDIDO, destinoOpcaoId: 'perdido', campos: { motivoPerda: 'preço' } },
      'u',
      { papel: 'DONO' },
    );

    expect(resultado).toEqual({ movidos: 3, ignorados: 2, falhas: [] });

    expect(mudarStatusDaOportunidade).toHaveBeenCalledWith(
      't',
      'o1',
      { status: 'k-perdido', motivoPerda: 'preço' },
      'u',
      { papel: 'DONO', statusEsperado: 'k-a' },
    );

    expect(buscarIdsAtivosDaEtapa.mock.calls[1][1].depoisDe).toBe('o3');
  });

  it('uma falha não para as outras; erro interno não vaza e arquivada vira ignorada', async () => {
    mudarStatusDaOportunidade
      .mockRejectedValueOnce(new Error('SELECT segredo'))
      .mockRejectedValueOnce(
        new AppError({
          statusCode: 400,
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'x',
          fields: { valor: ['Informe o valor'] },
        }),
      )
      .mockRejectedValueOnce(new Error('sumiu'));

    buscarOportunidade
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ archived_at: new Date() });

    const { movidos, ignorados, falhas } = await moverNegociosDaEtapa('t', PEDIDO, 'u');

    expect({ movidos, ignorados }).toEqual({ movidos: 0, ignorados: 3 });

    expect(falhas).toEqual([
      expect.objectContaining({ oportunidadeId: 'o1', codigo: ERROR_CODES.INTERNAL_ERROR }),
      expect.objectContaining({ oportunidadeId: 'o2', motivo: 'Informe o valor' }),
    ]);

    expect(JSON.stringify(falhas)).not.toContain('segredo');
  });
});
