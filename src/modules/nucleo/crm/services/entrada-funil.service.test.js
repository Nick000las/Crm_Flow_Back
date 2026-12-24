import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import {
  buscarChaveDaEntrada,
  buscarPipelines,
  desligarEtapaEntrada,
  ligarEtapaEntrada,
} from '../adapters/crm-pipelines.repository.js';
import { CATEGORIAS_STATUS, ETAPA_ENTRADA } from '../constants.js';
import {
  desligarEntrada,
  etapaDeEntradaDoFunil,
  etapaDeNascimentoDoFunilPadrao,
  ligarEntrada,
} from './entrada-funil.service.js';
import { moverNegociosDaEtapa } from './mover-negocios.service.js';

vi.mock('../adapters/crm-options.repository.js', () => ({ buscarStatusDoPipeline: vi.fn() }));

vi.mock('../adapters/crm-pipelines.repository.js', () => ({
  buscarChaveDaEntrada: vi.fn(),
  buscarPipelines: vi.fn(),
  desligarEtapaEntrada: vi.fn(),
  ligarEtapaEntrada: vi.fn(),
}));

vi.mock('./listas.service.js', () => ({ chaveUnica: vi.fn() }));
vi.mock('./mover-negocios.service.js', () => ({ moverNegociosDaEtapa: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const PIPELINE = { id: 'p', entrada_key: 'entrada' };
const ABERTO = CATEGORIAS_STATUS.ABERTO;
const ETAPAS = [
  { id: 'e', key: 'entrada', ativo: true, category: ABERTO },
  { id: 'i', key: 'inativa', ativo: false, category: ABERTO },
  { id: 'n', key: 'novo', ativo: true, category: ABERTO },
];
const gestor = { usuarioId: 'u', papel: 'DONO' };

beforeEach(() => {
  vi.resetAllMocks();
});

describe('etapaDeEntradaDoFunil', () => {
  it('lê a chave no tenant e no funil', async () => {
    buscarChaveDaEntrada.mockResolvedValue('entrada');

    await expect(etapaDeEntradaDoFunil(TENANT, 'p')).resolves.toBe('entrada');
    expect(buscarChaveDaEntrada).toHaveBeenCalledWith(TENANT, 'p');
  });
});

describe('etapaDeNascimentoDoFunilPadrao', () => {
  it('quem chega pelo canal nasce na Entrada', async () => {
    buscarChaveDaEntrada.mockResolvedValue('entrada');

    await expect(etapaDeNascimentoDoFunilPadrao(TENANT, { naEntrada: true })).resolves.toBe(
      'entrada',
    );

    expect(buscarPipelines).not.toHaveBeenCalled();
  });

  it('sem Entrada ligada: null', async () => {
    buscarChaveDaEntrada.mockResolvedValue(null);

    await expect(etapaDeNascimentoDoFunilPadrao(TENANT, { naEntrada: false })).resolves.toBeNull();
  });

  it('cadastro à mão pula a Entrada e etapas inativas', async () => {
    buscarChaveDaEntrada.mockResolvedValue('entrada');
    buscarPipelines.mockResolvedValue([{ id: 'x' }, { id: 'p', padrao: true }]);
    buscarStatusDoPipeline.mockResolvedValue(ETAPAS);

    await expect(etapaDeNascimentoDoFunilPadrao(TENANT, { naEntrada: false })).resolves.toBe(
      'novo',
    );

    expect(buscarStatusDoPipeline).toHaveBeenCalledWith(TENANT, 'p');
  });

  it('sem funil padrão: null', async () => {
    buscarChaveDaEntrada.mockResolvedValue('entrada');
    buscarPipelines.mockResolvedValue([]);

    await expect(etapaDeNascimentoDoFunilPadrao(TENANT, { naEntrada: false })).resolves.toBeNull();
  });
});

describe('ligarEntrada', () => {
  it('liga no funil do tenant com o nome e a cor padrão', async () => {
    ligarEtapaEntrada.mockResolvedValue({ id: 'p' });

    await expect(ligarEntrada(TENANT, PIPELINE)).resolves.toEqual({ id: 'p' });

    expect(ligarEtapaEntrada).toHaveBeenCalledWith(
      TENANT,
      'p',
      expect.objectContaining({ nome: ETAPA_ENTRADA.NOME, cor: ETAPA_ENTRADA.COR }),
    );
  });
});

describe('desligarEntrada', () => {
  it('sem próxima etapa aberta: 409 e nada muda', async () => {
    buscarStatusDoPipeline.mockResolvedValue([ETAPAS[0], ETAPAS[1]]);

    await expect(desligarEntrada(TENANT, PIPELINE, gestor)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
    });

    expect(desligarEtapaEntrada).not.toHaveBeenCalled();
  });

  it('move os negócios para a próxima etapa e só então desativa', async () => {
    buscarStatusDoPipeline.mockResolvedValue(ETAPAS);
    moverNegociosDaEtapa.mockResolvedValue({ falhas: [] });
    desligarEtapaEntrada.mockResolvedValue('salvo');

    await expect(desligarEntrada(TENANT, PIPELINE, gestor)).resolves.toBe('salvo');

    expect(moverNegociosDaEtapa).toHaveBeenCalledWith(
      TENANT,
      { pipelineId: 'p', opcaoId: 'e', destinoOpcaoId: 'n' },
      'u',
      { papel: 'DONO' },
    );

    expect(desligarEtapaEntrada.mock.calls).toEqual([
      [TENANT, 'p', { desativarEtapa: false }],
      [TENANT, 'p', { desativarEtapa: true }],
    ]);
  });

  it('negócio que não moveu: religa a Entrada e devolve 409', async () => {
    buscarStatusDoPipeline.mockResolvedValue(ETAPAS);
    moverNegociosDaEtapa.mockResolvedValue({ falhas: [{ id: 'd' }] });

    await expect(desligarEntrada(TENANT, PIPELINE, gestor)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect(ligarEtapaEntrada).toHaveBeenCalledWith(TENANT, 'p', expect.any(Object));
    expect(desligarEtapaEntrada).toHaveBeenCalledTimes(1);
  });
});
