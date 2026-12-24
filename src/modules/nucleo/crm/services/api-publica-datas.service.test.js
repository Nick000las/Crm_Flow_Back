import { beforeEach, describe, expect, it, vi } from 'vitest';

import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  COLUNAS_DE_DATA,
  filtrarPessoasParadas,
  lerDataDaPessoa,
  listarCamposPersonalizadosDeData,
  listarPessoasNaData,
} from '../adapters/crm-datas.repository.js';
import {
  dataDoCampoDaPessoa,
  filtrarPessoasSemInteracao,
  listarCamposDeData,
  listarPessoasPorData,
} from './api-publica-datas.service.js';

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../adapters/crm-datas.repository.js', async (importOriginal) => ({
  COLUNAS_DE_DATA: (await importOriginal()).COLUNAS_DE_DATA,
  filtrarPessoasParadas: vi.fn(),
  lerDataDaPessoa: vi.fn(),
  listarCamposPersonalizadosDeData: vi.fn(),
  listarPessoasNaData: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const PESSOA = '00000000-0000-4000-8000-000000000002';
const LIMITE = 10;
const PERSONALIZADO = { chave: 'campo-x', nome: 'Renovação' };

beforeEach(() => {
  vi.resetAllMocks();
  moduloAtivo.mockResolvedValue(true);
  listarCamposPersonalizadosDeData.mockResolvedValue([PERSONALIZADO]);
});

describe('listarCamposDeData', () => {
  it('junta as colunas do sistema (com nome) e os personalizados do tenant', async () => {
    const campos = await listarCamposDeData(TENANT);

    expect(campos.map((campo) => campo.chave)).toEqual([
      ...Object.keys(COLUNAS_DE_DATA),
      PERSONALIZADO.chave,
    ]);

    expect(campos.every((campo) => campo.nome)).toBe(true);
    expect(listarCamposPersonalizadosDeData).toHaveBeenCalledWith(TENANT);
  });

  it('CRM desligado: lista vazia sem ler o banco', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(listarCamposDeData(TENANT)).resolves.toEqual([]);
    expect(listarCamposPersonalizadosDeData).not.toHaveBeenCalled();
  });

  it('tenant inválido: 400', async () => {
    await expect(listarCamposDeData('x')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    expect(moduloAtivo).not.toHaveBeenCalled();
  });
});

describe('listarPessoasPorData', () => {
  it('campo ativo: consulta no tenant', async () => {
    listarPessoasNaData.mockResolvedValue([PESSOA]);

    const consulta = { campo: PERSONALIZADO.chave, data: '2026-12-24', limite: LIMITE };

    await expect(listarPessoasPorData(TENANT, consulta)).resolves.toEqual([PESSOA]);
    expect(listarPessoasNaData).toHaveBeenCalledWith(TENANT, consulta);
  });

  it('campo desativado depois de configurar: ninguém', async () => {
    await expect(listarPessoasPorData(TENANT, { campo: 'sumiu' })).resolves.toEqual([]);
    expect(listarPessoasNaData).not.toHaveBeenCalled();
  });

  it('CRM desligado: ninguém', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(listarPessoasPorData(TENANT, { campo: PERSONALIZADO.chave })).resolves.toEqual([]);
    expect(listarPessoasNaData).not.toHaveBeenCalled();
  });
});

describe('dataDoCampoDaPessoa', () => {
  it('lê a data no tenant', async () => {
    lerDataDaPessoa.mockResolvedValue('2026-12-24');

    await expect(dataDoCampoDaPessoa(TENANT, PESSOA, 'campo-x')).resolves.toBe('2026-12-24');
    expect(lerDataDaPessoa).toHaveBeenCalledWith(TENANT, PESSOA, 'campo-x');
  });

  it('CRM desligado: null', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(dataDoCampoDaPessoa(TENANT, PESSOA, 'campo-x')).resolves.toBeNull();
    expect(lerDataDaPessoa).not.toHaveBeenCalled();
  });

  it('pessoa inválida: 400', async () => {
    await expect(dataDoCampoDaPessoa(TENANT, 'x', 'campo-x')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    expect(lerDataDaPessoa).not.toHaveBeenCalled();
  });
});

describe('filtrarPessoasSemInteracao', () => {
  const consulta = { pipelineId: 'p', etapa: null, pessoaIds: [PESSOA], ate: new Date() };

  it('repassa a consulta no tenant', async () => {
    filtrarPessoasParadas.mockResolvedValue([PESSOA]);

    await expect(filtrarPessoasSemInteracao(TENANT, consulta)).resolves.toEqual([PESSOA]);
    expect(filtrarPessoasParadas).toHaveBeenCalledWith(TENANT, consulta);
  });

  it('CRM desligado: ninguém', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(filtrarPessoasSemInteracao(TENANT, consulta)).resolves.toEqual([]);
    expect(filtrarPessoasParadas).not.toHaveBeenCalled();
  });
});
