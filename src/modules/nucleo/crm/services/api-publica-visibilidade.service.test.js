import { beforeEach, describe, expect, it, vi } from 'vitest';

import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import {
  buscarOportunidade,
  listarIdsDeOportunidadesAbertas,
} from '../adapters/crm-oportunidades.repository.js';
import { buscarLeadPorId, buscarPessoasForaDaLixeira } from '../adapters/leads.repository.js';
import {
  oportunidadeAbertaUnicaDaPessoa,
  oportunidadeVisivelParaOPapel,
  pessoasVisiveisParaOPapel,
  pessoaVisivelParaOPapel,
} from './api-publica-visibilidade.service.js';
import { pessoasVisiveis, pipelinesOcultos } from './visibilidade-pipeline.service.js';

vi.mock('#core/db/tenantClient.js', () => ({ getTenantClient: vi.fn() }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../adapters/crm-oportunidades.repository.js', () => ({
  buscarOportunidade: vi.fn(),
  listarIdsDeOportunidadesAbertas: vi.fn(),
}));

vi.mock('../adapters/leads.repository.js', () => ({
  buscarLeadPorId: vi.fn(),
  buscarPessoasForaDaLixeira: vi.fn(),
}));

vi.mock('./visibilidade-pipeline.service.js', () => ({
  pessoasVisiveis: vi.fn(),
  pipelinesOcultos: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const PESSOA = '00000000-0000-4000-8000-000000000002';
const DEAL = '00000000-0000-4000-8000-000000000003';
const PAPEL = ROLES.OPERADOR;
const QUANTAS_BASTAM = 2;

beforeEach(() => {
  vi.resetAllMocks();
  moduloAtivo.mockResolvedValue(true);
  pipelinesOcultos.mockResolvedValue([]);
});

describe('pessoaVisivelParaOPapel', () => {
  it('pessoa visível', async () => {
    buscarLeadPorId.mockResolvedValue({ id: PESSOA });
    pessoasVisiveis.mockResolvedValue(new Set([PESSOA]));

    await expect(pessoaVisivelParaOPapel(TENANT, PESSOA, PAPEL)).resolves.toBe(true);
    expect(buscarLeadPorId).toHaveBeenCalledWith(TENANT, PESSOA);
    expect(pessoasVisiveis).toHaveBeenCalledWith(TENANT, [PESSOA], PAPEL);
  });

  it('oculta ao papel: false', async () => {
    buscarLeadPorId.mockResolvedValue({ id: PESSOA });
    pessoasVisiveis.mockResolvedValue(new Set());

    await expect(pessoaVisivelParaOPapel(TENANT, PESSOA, PAPEL)).resolves.toBe(false);
  });

  it('inexistente, na lixeira ou de outro tenant: false', async () => {
    buscarLeadPorId.mockResolvedValue(null);

    await expect(pessoaVisivelParaOPapel(TENANT, PESSOA, PAPEL)).resolves.toBe(false);
    expect(pessoasVisiveis).not.toHaveBeenCalled();
  });
});

describe('pessoasVisiveisParaOPapel', () => {
  it('tira repetidos e filtra pela lixeira antes da visibilidade', async () => {
    buscarPessoasForaDaLixeira.mockResolvedValue([PESSOA]);
    pessoasVisiveis.mockResolvedValue(new Set([PESSOA]));

    await expect(pessoasVisiveisParaOPapel(TENANT, [PESSOA, PESSOA], PAPEL)).resolves.toEqual(
      new Set([PESSOA]),
    );

    expect(buscarPessoasForaDaLixeira).toHaveBeenCalledWith(TENANT, [PESSOA]);
  });

  it('lista vazia não consulta', async () => {
    await expect(pessoasVisiveisParaOPapel(TENANT, [], PAPEL)).resolves.toEqual(new Set());
    expect(buscarPessoasForaDaLixeira).not.toHaveBeenCalled();
  });

  it('um id inválido: 400', async () => {
    await expect(pessoasVisiveisParaOPapel(TENANT, ['x'], PAPEL)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });
  });
});

describe('oportunidadeVisivelParaOPapel', () => {
  const negocio = { id: DEAL, lead_id: PESSOA, pipeline_id: 'p' };

  it('visível, com ou sem a pessoa', async () => {
    buscarOportunidade.mockResolvedValue(negocio);

    await expect(oportunidadeVisivelParaOPapel(TENANT, DEAL, PAPEL)).resolves.toBe(true);
    await expect(oportunidadeVisivelParaOPapel(TENANT, DEAL, PAPEL, PESSOA)).resolves.toBe(true);
    expect(buscarOportunidade).toHaveBeenCalledWith(TENANT, DEAL);
  });

  it.each([
    ['CRM desligado', () => moduloAtivo.mockResolvedValue(false), PESSOA],
    ['inexistente', () => buscarOportunidade.mockResolvedValue(null), PESSOA],
    ['de outra pessoa', () => {}, 'outra'],
    ['funil oculto', () => pipelinesOcultos.mockResolvedValue(['p']), PESSOA],
  ])('%s: false', async (_nome, preparar, pessoa) => {
    buscarOportunidade.mockResolvedValue(negocio);
    preparar();

    await expect(oportunidadeVisivelParaOPapel(TENANT, DEAL, PAPEL, pessoa)).resolves.toBe(false);
  });
});

describe('oportunidadeAbertaUnicaDaPessoa', () => {
  it('uma só: devolve o id', async () => {
    listarIdsDeOportunidadesAbertas.mockResolvedValue([DEAL]);

    await expect(oportunidadeAbertaUnicaDaPessoa(TENANT, PESSOA)).resolves.toBe(DEAL);
    expect(listarIdsDeOportunidadesAbertas).toHaveBeenCalledWith(TENANT, PESSOA, QUANTAS_BASTAM);
  });

  it.each([[[]], [['a', 'b']]])('nenhuma ou várias (%j): null', async (ids) => {
    listarIdsDeOportunidadesAbertas.mockResolvedValue(ids);

    await expect(oportunidadeAbertaUnicaDaPessoa(TENANT, PESSOA)).resolves.toBeNull();
  });

  it('CRM desligado: null sem consultar', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(oportunidadeAbertaUnicaDaPessoa(TENANT, PESSOA)).resolves.toBeNull();
    expect(listarIdsDeOportunidadesAbertas).not.toHaveBeenCalled();
  });
});
