import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarConflitos,
  buscarItemEstruturado,
  comCatalogo,
  contarItens,
  gravarItemEstruturado,
  inserirItemEstruturado,
  listarAuditoriaDoItem,
  listarCategorias,
  listarChavesDosItens,
  listarItensEstruturados,
  marcarArquivado,
  registrarAuditoriaDoCatalogo,
} from '../adapters/crm-catalogo-estruturado.repository.js';
import { LIMITES_CATALOGO_ESTRUTURADO as L } from '../constants.js';
import {
  auditoriaDoItem,
  criarItemEstruturado,
  exportarCatalogo,
  importarCatalogo,
  listarItensDoCatalogoPorTenant,
  mudarArquivamento,
  previaDaImportacao,
  salvarItemEstruturado,
} from './catalogo-estruturado.service.js';

vi.mock('../adapters/crm-catalogo-estruturado.repository.js', () => ({
  buscarConflitos: vi.fn(),
  buscarItemEstruturado: vi.fn(),
  comCatalogo: vi.fn(),
  contarItens: vi.fn(),
  gravarItemEstruturado: vi.fn(),
  inserirItemEstruturado: vi.fn(),
  listarAuditoriaDoItem: vi.fn(),
  listarCategorias: vi.fn(),
  listarChavesDosItens: vi.fn(),
  listarItensEstruturados: vi.fn(),
  marcarArquivado: vi.fn(),
  registrarAuditoriaDoCatalogo: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-000000000009';
const ITEM = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000b2';
const PRECO = 15_000;
const PRECO_NOVO = 20_000;
const VERSAO = 3;
const EM = new Date('2026-12-01T10:00:00.000Z');
const HOJE = new Date('2026-12-05T15:00:00.000Z');
const VERSAO_SEGUINTE = 2;
const TX = { falso: true };
const QUEM = { tenantId: TENANT, usuarioId: USUARIO };
const SEGUNDA_LINHA = 2;

const corpo = (extra = {}) => ({
  nome: 'Plano',
  tipo: 'servico',
  codigo: null,
  categoria: null,
  descricaoCurta: null,
  descricao: null,
  preco: { centavos: PRECO, aPartirDe: false },
  unidade: null,
  precoEspecial: null,
  composicao: [],
  prazo: null,
  ativo: true,
  ordem: 0,
  ...extra,
});

const linha = (extra = {}) => ({
  id: ITEM,
  nome: 'Plano',
  tipo: 'servico',
  descricao: null,
  preco_centavos: PRECO,
  a_partir_de: false,
  ativo: true,
  created_at: EM,
  updated_at: EM,
  versao: VERSAO,
  ...extra,
});

const erroEsperado = (statusCode, code, fields) => ({
  statusCode,
  code,
  ...(fields ? { fields } : {}),
});

beforeEach(() => {
  vi.resetAllMocks();
  comCatalogo.mockImplementation((_tenant, callback) => callback(TX));
  contarItens.mockResolvedValue(0);
  buscarConflitos.mockResolvedValue([]);
  listarChavesDosItens.mockResolvedValue([]);
  listarItensEstruturados.mockResolvedValue([]);
  listarCategorias.mockResolvedValue([]);
  registrarAuditoriaDoCatalogo.mockResolvedValue(undefined);
});

describe('criarItemEstruturado', () => {
  it('acima do teto (500 itens): 409 e nada é inserido', async () => {
    contarItens.mockResolvedValue(L.ITENS_POR_EMPRESA);

    await expect(criarItemEstruturado(QUEM, corpo())).rejects.toMatchObject(
      erroEsperado(HTTP_STATUS.CONFLICT, ERROR_CODES.RESOURCE_CONFLICT, {
        nome: [expect.any(String)],
      }),
    );

    expect(inserirItemEstruturado).not.toHaveBeenCalled();
    expect(registrarAuditoriaDoCatalogo).not.toHaveBeenCalled();
  });

  it('nome repetido (sem diferenciar caixa): 409 em fields.nome', async () => {
    buscarConflitos.mockResolvedValue([{ nome: 'PLANO', codigo: null }]);

    await expect(criarItemEstruturado(QUEM, corpo())).rejects.toMatchObject(
      erroEsperado(HTTP_STATUS.CONFLICT, ERROR_CODES.RESOURCE_CONFLICT, {
        nome: [expect.any(String)],
      }),
    );

    expect(inserirItemEstruturado).not.toHaveBeenCalled();
  });

  it('código repetido: 409 em fields.codigo', async () => {
    buscarConflitos.mockResolvedValue([{ nome: 'Outro', codigo: 'x-1' }]);

    await expect(criarItemEstruturado(QUEM, corpo({ codigo: 'X-1' }))).rejects.toMatchObject(
      erroEsperado(HTTP_STATUS.CONFLICT, ERROR_CODES.RESOURCE_CONFLICT, {
        codigo: [expect.any(String)],
      }),
    );
  });

  it('cria e grava a auditoria "criado"', async () => {
    inserirItemEstruturado.mockResolvedValue(linha({ versao: 1 }));

    const item = await criarItemEstruturado(QUEM, corpo());

    expect(item).toMatchObject({ id: ITEM, nome: 'Plano', versao: 1 });

    expect(inserirItemEstruturado).toHaveBeenCalledWith(
      TX,
      TENANT,
      expect.objectContaining({ nome: 'Plano', precoCentavos: PRECO, composicao: '[]' }),
      USUARIO,
    );

    expect(registrarAuditoriaDoCatalogo).toHaveBeenCalledWith(TX, TENANT, {
      itemId: ITEM,
      nome: 'Plano',
      acao: 'criado',
      versao: 1,
      campos: [],
      usuarioId: USUARIO,
    });
  });
});

describe('salvarItemEstruturado', () => {
  it('item inexistente: 404', async () => {
    buscarItemEstruturado.mockResolvedValue(null);

    await expect(
      salvarItemEstruturado(QUEM, ITEM, corpo({ versao: VERSAO })),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('versão diferente: 409 em fields.versao e não grava', async () => {
    buscarItemEstruturado.mockResolvedValue(linha());

    await expect(
      salvarItemEstruturado(QUEM, ITEM, corpo({ versao: VERSAO - 1 })),
    ).rejects.toMatchObject(
      erroEsperado(HTTP_STATUS.CONFLICT, ERROR_CODES.RESOURCE_CONFLICT, {
        versao: [expect.any(String)],
      }),
    );

    expect(gravarItemEstruturado).not.toHaveBeenCalled();
    expect(registrarAuditoriaDoCatalogo).not.toHaveBeenCalled();
  });

  it('trava a linha e ignora o próprio item na checagem de nome', async () => {
    buscarItemEstruturado.mockResolvedValue(linha());
    gravarItemEstruturado.mockResolvedValue(linha());

    await salvarItemEstruturado(QUEM, ITEM, corpo({ versao: VERSAO }));

    expect(buscarItemEstruturado).toHaveBeenCalledWith(TX, TENANT, ITEM, { travar: true });

    expect(buscarConflitos).toHaveBeenCalledWith(
      TX,
      TENANT,
      expect.objectContaining({ nome: 'Plano', codigo: null, exceto: ITEM }),
    );
  });

  it('grava auditoria "editado" só com os campos que mudaram', async () => {
    buscarItemEstruturado.mockResolvedValue(linha());

    gravarItemEstruturado.mockResolvedValue(
      linha({ versao: VERSAO + 1, preco_centavos: PRECO_NOVO, ativo: false }),
    );

    const item = await salvarItemEstruturado(
      QUEM,
      ITEM,
      corpo({ versao: VERSAO, preco: { centavos: PRECO_NOVO, aPartirDe: false }, ativo: false }),
    );

    expect(item.versao).toBe(VERSAO + 1);

    expect(registrarAuditoriaDoCatalogo).toHaveBeenCalledWith(TX, TENANT, {
      itemId: ITEM,
      nome: 'Plano',
      acao: 'editado',
      versao: VERSAO + 1,
      campos: ['preco', 'ativo'],
      usuarioId: USUARIO,
    });
  });

  it('nada mudou: não grava auditoria', async () => {
    buscarItemEstruturado.mockResolvedValue(linha());
    gravarItemEstruturado.mockResolvedValue(linha());

    await salvarItemEstruturado(QUEM, ITEM, corpo({ versao: VERSAO }));

    expect(registrarAuditoriaDoCatalogo).not.toHaveBeenCalled();
  });
});

describe('obter e arquivar', () => {
  it('arquivar: marca, devolve o item e audita "arquivado"', async () => {
    buscarItemEstruturado.mockResolvedValue(linha());

    marcarArquivado.mockResolvedValue(
      linha({ versao: VERSAO + 1, ativo: false, arquivado_em: EM }),
    );

    const item = await mudarArquivamento(QUEM, ITEM, true);

    expect(marcarArquivado).toHaveBeenCalledWith(TX, TENANT, ITEM, {
      arquivar: true,
      usuarioId: USUARIO,
    });

    expect(item).toMatchObject({ arquivado: true, ativo: false });

    expect(registrarAuditoriaDoCatalogo).toHaveBeenCalledWith(
      TX,
      TENANT,
      expect.objectContaining({ acao: 'arquivado', versao: VERSAO + 1 }),
    );
  });

  it('desarquivar: audita "desarquivado"', async () => {
    buscarItemEstruturado.mockResolvedValue(linha({ ativo: false, arquivado_em: EM }));
    marcarArquivado.mockResolvedValue(linha({ versao: VERSAO + 1, ativo: false }));

    const item = await mudarArquivamento(QUEM, ITEM, false);

    expect(item.arquivado).toBe(false);

    expect(registrarAuditoriaDoCatalogo).toHaveBeenCalledWith(
      TX,
      TENANT,
      expect.objectContaining({ acao: 'desarquivado' }),
    );
  });

  it('já no estado pedido (versão não mudou): sem auditoria', async () => {
    buscarItemEstruturado.mockResolvedValue(linha({ arquivado_em: EM }));
    marcarArquivado.mockResolvedValue(linha({ arquivado_em: EM }));

    await mudarArquivamento(QUEM, ITEM, true);

    expect(registrarAuditoriaDoCatalogo).not.toHaveBeenCalled();
  });

  it('item inexistente: 404 ao arquivar e ao desarquivar', async () => {
    buscarItemEstruturado.mockResolvedValue(null);

    for (const arquivar of [true, false]) {
      await expect(mudarArquivamento(QUEM, ITEM, arquivar)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
        code: ERROR_CODES.RESOURCE_NOT_FOUND,
      });
    }

    expect(marcarArquivado).not.toHaveBeenCalled();
  });
});

describe('auditoriaDoItem', () => {
  it('formata os eventos e pede no máximo 50', async () => {
    listarAuditoriaDoItem.mockResolvedValue([
      {
        id: OUTRO,
        acao: 'editado',
        versao: VERSAO_SEGUINTE,
        usuario_id: USUARIO,
        campos: ['nome'],
        created_at: EM,
      },
    ]);

    expect(await auditoriaDoItem(TENANT, ITEM)).toEqual({
      eventos: [
        {
          id: OUTRO,
          acao: 'editado',
          versao: VERSAO_SEGUINTE,
          usuarioId: USUARIO,
          campos: ['nome'],
          criadoEm: EM.toISOString(),
        },
      ],
    });

    expect(listarAuditoriaDoItem).toHaveBeenCalledWith(TX, TENANT, ITEM, L.AUDITORIA_POR_ITEM);
  });
});

describe('previaDaImportacao', () => {
  it('linha errada: podeImportar false, com o resumo', async () => {
    const previa = await previaDaImportacao(TENANT, 'nome;preco\nA;abc\nB;10,00');

    expect(previa.podeImportar).toBe(false);
    expect(previa.resumo).toEqual({ total: SEGUNDA_LINHA, criar: 1, atualizar: 0, comErro: 1 });
    expect(previa.linhas[0].acao).toBe('erro');
    expect(previa.colunasReconhecidas).toEqual(['nome', 'preco']);
  });

  it('tudo certo: podeImportar true; atualiza quem já existe', async () => {
    listarChavesDosItens.mockResolvedValue([{ id: ITEM, nome: 'A', codigo: null, versao: 1 }]);

    const previa = await previaDaImportacao(TENANT, 'nome\nA\nB');

    expect(previa.podeImportar).toBe(true);
    expect(previa.resumo).toMatchObject({ criar: 1, atualizar: 1, comErro: 0 });
    expect(previa.avisos).toEqual([]);
  });

  it('passaria de 500 itens: podeImportar false com aviso', async () => {
    listarChavesDosItens.mockResolvedValue(
      Array.from({ length: L.ITENS_POR_EMPRESA }, (_, i) => ({
        id: `id-${i}`,
        nome: `Existente ${i}`,
        codigo: null,
        versao: 1,
      })),
    );

    const previa = await previaDaImportacao(TENANT, 'nome\nNovo');

    expect(previa.podeImportar).toBe(false);
    expect(previa.avisos).toHaveLength(1);
  });

  it('erro de estrutura (sem coluna nome): 400', async () => {
    await expect(previaDaImportacao(TENANT, 'preco\n10')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  });
});

describe('importarCatalogo', () => {
  it('com erro em qualquer linha: 400 e nenhuma escrita', async () => {
    await expect(importarCatalogo(QUEM, 'nome;preco\nA;10,00\nB;abc')).rejects.toMatchObject(
      erroEsperado(HTTP_STATUS.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, {
        texto: [expect.any(String)],
      }),
    );

    expect(inserirItemEstruturado).not.toHaveBeenCalled();
    expect(gravarItemEstruturado).not.toHaveBeenCalled();
    expect(registrarAuditoriaDoCatalogo).not.toHaveBeenCalled();
  });

  it('passaria de 500 itens: 400 e nenhuma escrita', async () => {
    listarChavesDosItens.mockResolvedValue(
      Array.from({ length: L.ITENS_POR_EMPRESA }, (_, i) => ({
        id: `id-${i}`,
        nome: `Existente ${i}`,
        codigo: null,
        versao: 1,
      })),
    );

    await expect(importarCatalogo(QUEM, 'nome\nNovo')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    expect(inserirItemEstruturado).not.toHaveBeenCalled();
  });

  it('conta criados e atualizados e audita "importado"', async () => {
    listarChavesDosItens.mockResolvedValue([{ id: ITEM, nome: 'Velho', codigo: null, versao: 1 }]);

    gravarItemEstruturado.mockResolvedValue(
      linha({ id: ITEM, nome: 'Velho', versao: VERSAO_SEGUINTE }),
    );

    inserirItemEstruturado.mockResolvedValue(linha({ id: OUTRO, nome: 'Novo', versao: 1 }));

    const resultado = await importarCatalogo(QUEM, 'nome;preco\nVelho;10,00\nNovo;20,00');

    expect(resultado).toEqual({ criados: 1, atualizados: 1 });

    expect(gravarItemEstruturado).toHaveBeenCalledWith(
      TX,
      TENANT,
      ITEM,
      expect.objectContaining({ nome: 'Velho' }),
      USUARIO,
    );

    expect(inserirItemEstruturado).toHaveBeenCalledTimes(1);
    expect(registrarAuditoriaDoCatalogo).toHaveBeenCalledTimes(SEGUNDA_LINHA);

    expect(registrarAuditoriaDoCatalogo).toHaveBeenCalledWith(
      TX,
      TENANT,
      expect.objectContaining({ acao: 'importado', itemId: OUTRO }),
    );
  });

  it('atualização que não mudou a versão não gera auditoria', async () => {
    listarChavesDosItens.mockResolvedValue([{ id: ITEM, nome: 'Velho', codigo: null, versao: 1 }]);
    gravarItemEstruturado.mockResolvedValue(linha({ id: ITEM, nome: 'Velho', versao: 1 }));

    expect(await importarCatalogo(QUEM, 'nome\nVelho')).toEqual({ criados: 0, atualizados: 1 });
    expect(registrarAuditoriaDoCatalogo).not.toHaveBeenCalled();
  });
});

describe('listarItensDoCatalogoPorTenant', () => {
  it('ids vazio: não consulta o banco', async () => {
    expect(await listarItensDoCatalogoPorTenant(TENANT, { ids: [] })).toEqual([]);

    expect(comCatalogo).not.toHaveBeenCalled();
    expect(listarItensEstruturados).not.toHaveBeenCalled();
  });

  it('por padrão só ativos não arquivados; com ativos false, todos', async () => {
    listarItensEstruturados.mockResolvedValue([linha()]);

    const itens = await listarItensDoCatalogoPorTenant(TENANT, { ids: [ITEM] });

    expect(itens).toHaveLength(1);

    expect(listarItensEstruturados).toHaveBeenLastCalledWith(TX, TENANT, {
      ids: [ITEM],
      ativo: true,
      arquivado: false,
      limite: L.LISTA_MAXIMA,
    });

    await listarItensDoCatalogoPorTenant(TENANT, { ativos: false });

    expect(listarItensEstruturados).toHaveBeenLastCalledWith(TX, TENANT, {
      ids: null,
      ativo: null,
      arquivado: null,
      limite: L.LISTA_MAXIMA,
    });
  });
});

describe('exportarCatalogo', () => {
  it('devolve catalogo-AAAA-MM-DD.csv (dia de Brasília) e o conteúdo', async () => {
    listarItensEstruturados.mockResolvedValue([linha()]);

    const { nomeDoArquivo, conteudo } = await exportarCatalogo(TENANT, HOJE);

    expect(nomeDoArquivo).toBe('catalogo-2026-12-05.csv');
    expect(conteudo).toContain('Plano');

    expect(listarItensEstruturados).toHaveBeenCalledWith(
      TX,
      TENANT,
      expect.objectContaining({ ativo: null, arquivado: false }),
    );
  });
});
