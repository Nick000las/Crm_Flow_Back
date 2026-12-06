import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  atualizarItem,
  buscarItem,
  buscarItemPorNome,
  criarItem as criarItemRepository,
  listarItens as listarItensRepository,
  removerItem,
} from '../adapters/crm-catalogo.repository.js';
import { LIMITES_CATALOGO } from '../constants.js';
import {
  criarItem,
  editarItem,
  excluirItem,
  formatarItem,
  listarItens,
  obterItem,
} from './catalogo.service.js';

vi.mock('../adapters/crm-catalogo.repository.js', () => ({
  listarItens: vi.fn(),
  buscarItem: vi.fn(),
  buscarItemPorNome: vi.fn(),
  criarItem: vi.fn(),
  atualizarItem: vi.fn(),
  removerItem: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ITEM = '00000000-0000-0000-0000-0000000000a1';
const PRECO = 15_000;
const PRECO_NOVO = 20_000;
const EM = new Date('2026-12-01T10:00:00.000Z');

function linha(extra = {}) {
  return {
    id: ITEM,
    nome: 'Consultoria',
    descricao: 'Hora técnica',
    preco_centavos: PRECO,
    a_partir_de: true,
    ativo: true,
    created_at: EM,
    updated_at: EM,
    ...extra,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('formatarItem', () => {
  it('devolve o preço no formato do contrato C3 v2', () => {
    expect(formatarItem(linha())).toEqual({
      id: ITEM,
      nome: 'Consultoria',
      descricao: 'Hora técnica',
      preco: { centavos: PRECO, aPartirDe: true },
      ativo: true,
      criadoEm: EM.toISOString(),
      atualizadoEm: EM.toISOString(),
    });
  });

  it('sem preço = sob consulta (preco: null)', () => {
    expect(formatarItem(linha({ preco_centavos: null, a_partir_de: false })).preco).toBeNull();
  });

  it('preço zero é um preço (gratuito), não sob consulta', () => {
    expect(formatarItem(linha({ preco_centavos: 0 })).preco).toEqual({
      centavos: 0,
      aPartirDe: true,
    });
  });
});

describe('listarItens', () => {
  it('usa o limite padrão e marca truncado quando há mais', async () => {
    listarItensRepository.mockResolvedValue(
      Array.from({ length: LIMITES_CATALOGO.LIMITE_PADRAO + 1 }, () => linha()),
    );

    const resposta = await listarItens(TENANT, { ativo: true });

    expect(listarItensRepository).toHaveBeenCalledWith(TENANT, {
      busca: undefined,
      ativo: true,
      limite: LIMITES_CATALOGO.LIMITE_PADRAO,
    });

    expect(resposta.itens).toHaveLength(LIMITES_CATALOGO.LIMITE_PADRAO);
    expect(resposta.truncado).toBe(true);
  });

  it('sem excesso, truncado é false', async () => {
    listarItensRepository.mockResolvedValue([linha()]);

    const resposta = await listarItens(TENANT);

    expect(resposta.itens).toHaveLength(1);
    expect(resposta.truncado).toBe(false);
  });
});

describe('obterItem', () => {
  it('item de outro tenant ou inexistente → 404', async () => {
    buscarItem.mockResolvedValue(undefined);

    await expect(obterItem(TENANT, ITEM)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
    });
  });
});

describe('criarItem', () => {
  it('grava preço e "a partir de"', async () => {
    buscarItemPorNome.mockResolvedValue(undefined);
    criarItemRepository.mockResolvedValue(linha());

    const item = await criarItem(TENANT, {
      nome: 'Consultoria',
      descricao: null,
      preco: { centavos: PRECO, aPartirDe: true },
      ativo: true,
    });

    expect(criarItemRepository).toHaveBeenCalledWith(TENANT, {
      nome: 'Consultoria',
      descricao: null,
      precoCentavos: PRECO,
      aPartirDe: true,
      ativo: true,
    });

    expect(item.preco).toEqual({ centavos: PRECO, aPartirDe: true });
  });

  it('sem preço grava sob consulta, sem "a partir de"', async () => {
    buscarItemPorNome.mockResolvedValue(undefined);
    criarItemRepository.mockResolvedValue(linha({ preco_centavos: null, a_partir_de: false }));

    await criarItem(TENANT, { nome: 'Projeto', descricao: null, preco: null, ativo: true });

    expect(criarItemRepository).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ precoCentavos: null, aPartirDe: false }),
    );
  });

  it('nome repetido → 409 com o campo nome', async () => {
    buscarItemPorNome.mockResolvedValue({ id: 'outro' });

    await expect(
      criarItem(TENANT, { nome: 'consultoria', descricao: null, preco: null, ativo: true }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      fields: { nome: ['Já existe um item com esse nome'] },
    });

    expect(criarItemRepository).not.toHaveBeenCalled();
  });
});

describe('editarItem', () => {
  it('item inexistente → 404 e nada é gravado', async () => {
    buscarItem.mockResolvedValue(undefined);

    await expect(editarItem(TENANT, ITEM, { ativo: false })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(atualizarItem).not.toHaveBeenCalled();
  });

  it('desativar mantém o resto do item', async () => {
    buscarItem.mockResolvedValue(linha());
    atualizarItem.mockResolvedValue(linha({ ativo: false }));

    const item = await editarItem(TENANT, ITEM, { ativo: false });

    expect(atualizarItem).toHaveBeenCalledWith(TENANT, ITEM, {
      nome: 'Consultoria',
      descricao: 'Hora técnica',
      precoCentavos: PRECO,
      aPartirDe: true,
      ativo: false,
    });

    expect(buscarItemPorNome).not.toHaveBeenCalled();
    expect(item.ativo).toBe(false);
  });

  it('preco: null volta para sob consulta e zera "a partir de"', async () => {
    buscarItem.mockResolvedValue(linha());
    atualizarItem.mockResolvedValue(linha({ preco_centavos: null, a_partir_de: false }));

    await editarItem(TENANT, ITEM, { preco: null });

    expect(atualizarItem).toHaveBeenCalledWith(
      TENANT,
      ITEM,
      expect.objectContaining({ precoCentavos: null, aPartirDe: false }),
    );
  });

  it('trocar o preço troca também o "a partir de" enviado', async () => {
    buscarItem.mockResolvedValue(linha());
    atualizarItem.mockResolvedValue(linha({ preco_centavos: PRECO_NOVO, a_partir_de: false }));

    await editarItem(TENANT, ITEM, { preco: { centavos: PRECO_NOVO, aPartirDe: false } });

    expect(atualizarItem).toHaveBeenCalledWith(
      TENANT,
      ITEM,
      expect.objectContaining({ precoCentavos: PRECO_NOVO, aPartirDe: false }),
    );
  });

  it('renomear para um nome que outro item usa → 409, ignorando o próprio item', async () => {
    buscarItem.mockResolvedValue(linha());
    buscarItemPorNome.mockResolvedValue({ id: 'outro' });

    await expect(editarItem(TENANT, ITEM, { nome: 'Projeto' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect(buscarItemPorNome).toHaveBeenCalledWith(TENANT, 'Projeto', ITEM);
    expect(atualizarItem).not.toHaveBeenCalled();
  });
});

describe('excluirItem', () => {
  it('remove e confirma', async () => {
    removerItem.mockResolvedValue({ id: ITEM });

    await expect(excluirItem(TENANT, ITEM)).resolves.toEqual({ removido: true });
  });

  it('item inexistente → 404', async () => {
    removerItem.mockResolvedValue(undefined);

    await expect(excluirItem(TENANT, ITEM)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });
});
