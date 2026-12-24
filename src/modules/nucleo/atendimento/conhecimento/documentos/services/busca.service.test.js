/* eslint-disable no-magic-numbers -- distâncias e pontuações dos casos */
/**
 * @file Testes unitários da busca por similaridade: validação, limite, pontuação e IA barrada.
 * Repository e IA simulados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { gerarEmbeddingsIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { buscarTrechosPorVetor } from '../adapters/documentos.repository.js';
import { BUSCA, EMBEDDINGS } from '../constants.js';
import { buscarPorPergunta, buscarTrechosSimilares } from './busca.service.js';

vi.mock('#modules/nucleo/atendimento/services/ia.service.js', () => ({
  gerarEmbeddingsIA: vi.fn(),
}));

vi.mock('../adapters/documentos.repository.js', () => ({ buscarTrechosPorVetor: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const VETOR = Array.from({ length: EMBEDDINGS.DIMENSOES }, () => 0);
const DEMAIS = BUSCA.LIMITE_MAXIMO + 1;
const INVALIDO = { statusCode: HTTP_STATUS.BAD_REQUEST };

beforeEach(() => {
  vi.resetAllMocks();

  buscarTrechosPorVetor.mockResolvedValue([
    { trechoId: 'a', distancia: 0.123456 },
    { trechoId: 'b', distancia: 0.9 },
  ]);
});

describe('buscarTrechosSimilares', () => {
  it('converte a distância em pontuação com 4 casas e usa o limite padrão', async () => {
    const trechos = await buscarTrechosSimilares({ tenantId: TENANT, vetor: VETOR });

    expect(trechos).toEqual([
      { trechoId: 'a', pontuacao: 0.8765 },
      { trechoId: 'b', pontuacao: 0.1 },
    ]);

    expect(buscarTrechosPorVetor).toHaveBeenCalledWith(TENANT, {
      vetor: VETOR,
      limite: BUSCA.LIMITE_PADRAO,
      efSearch: BUSCA.EF_SEARCH,
    });
  });

  it('corta o limite no teto e filtra pela pontuação mínima', async () => {
    const trechos = await buscarTrechosSimilares({
      tenantId: TENANT,
      vetor: VETOR,
      limite: DEMAIS,
      pontuacaoMinima: 0.5,
    });

    expect(trechos.map(({ trechoId }) => trechoId)).toEqual(['a']);
    expect(buscarTrechosPorVetor.mock.calls[0][1].limite).toBe(BUSCA.LIMITE_MAXIMO);
  });

  it.each([
    ['tenant', { tenantId: 'x', vetor: VETOR }],
    ['vetor curto', { tenantId: TENANT, vetor: [1] }],
    ['vetor com NaN', { tenantId: TENANT, vetor: [...VETOR.slice(1), Number.NaN] }],
    ['limite zero', { tenantId: TENANT, vetor: VETOR, limite: 0 }],
    ['limite fracionado', { tenantId: TENANT, vetor: VETOR, limite: 1.5 }],
  ])('%s inválido → 400 sem consultar', async (_caso, busca) => {
    await expect(buscarTrechosSimilares(busca)).rejects.toMatchObject(INVALIDO);
    expect(buscarTrechosPorVetor).not.toHaveBeenCalled();
  });
});

describe('buscarPorPergunta', () => {
  it('gera o embedding do tenant e busca', async () => {
    gerarEmbeddingsIA.mockResolvedValue({ semIA: false, vetores: [VETOR] });

    const resposta = await buscarPorPergunta({ tenantId: TENANT, pergunta: 'preço?' });

    expect(gerarEmbeddingsIA).toHaveBeenCalledWith({ tenantId: TENANT, textos: ['preço?'] }, {});
    expect(resposta.semIA).toBe(false);
    expect(resposta.trechos).toHaveLength(2);
  });

  it('IA barrada: devolve o motivo sem buscar', async () => {
    gerarEmbeddingsIA.mockResolvedValue({ semIA: true, motivo: 'teto' });

    expect(await buscarPorPergunta({ tenantId: TENANT, pergunta: 'p' })).toEqual({
      semIA: true,
      motivo: 'teto',
    });

    expect(buscarTrechosPorVetor).not.toHaveBeenCalled();
  });

  it('pergunta em branco → 400 sem gastar IA', async () => {
    await expect(buscarPorPergunta({ tenantId: TENANT, pergunta: '  ' })).rejects.toMatchObject(
      INVALIDO,
    );

    expect(gerarEmbeddingsIA).not.toHaveBeenCalled();
  });
});
