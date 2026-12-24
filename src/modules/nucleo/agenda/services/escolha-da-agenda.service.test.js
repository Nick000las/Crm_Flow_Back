/* eslint-disable no-magic-numbers -- valores literais nos casos */
/**
 * @file Testes da leitura do catálogo para a escolha do bot (C14 v1.4), com o repository e o
 * resolvedor puro simulados (a regra da escolha tem teste próprio).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ERROR_CODES } from '#shared/http/error-codes.js';

import { lerCatalogoDaEscolha } from '../adapters/agenda-escolha.repository.js';
import { LIMITES_AGENDA } from '../constants.js';
import { resolverEscolha } from './escolha-da-agenda.js';
import { resolverEscolhaDaAgenda } from './escolha-da-agenda.service.js';

vi.mock('../adapters/agenda-escolha.repository.js', () => ({ lerCatalogoDaEscolha: vi.fn() }));

vi.mock('./escolha-da-agenda.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolverEscolha: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();

  lerCatalogoDaEscolha.mockResolvedValue({
    servicos: [{ id: 's', nome: 'Corte', duracao_minutos: 30 }],
    recursos: [{ id: 'r', tipo: 'sala', nome: 'Sala', unidade_id: null, servico_ids: null }],
  });
});

describe('resolverEscolhaDaAgenda', () => {
  it('converte o catálogo e limpa os nomes do pedido', async () => {
    await resolverEscolhaDaAgenda('t', { servico: '  Corte ', unidade: '   ', avulso: 'sim' });

    expect(resolverEscolha).toHaveBeenCalledWith(
      {
        servicos: [{ id: 's', nome: 'Corte', duracaoMinutos: 30 }],
        recursos: [{ id: 'r', tipo: 'sala', nome: 'Sala', unidadeId: null, servicoIds: [] }],
      },
      {
        servico: 'Corte',
        unidade: null,
        profissional: null,
        avulso: false,
        qualquerProfissional: false,
      },
    );
  });

  it('nome grande demais: erro de campo, sem ler o catálogo', async () => {
    await expect(
      resolverEscolhaDaAgenda('t', { profissional: 'a'.repeat(LIMITES_AGENDA.NOME_MAXIMO + 1) }),
    ).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_ERROR });

    expect(lerCatalogoDaEscolha).not.toHaveBeenCalled();
  });
});
