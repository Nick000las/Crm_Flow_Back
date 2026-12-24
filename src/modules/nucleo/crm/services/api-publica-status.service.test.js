import { beforeEach, describe, expect, it, vi } from 'vitest';

import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { buscarPessoasPorChaveDeTelefone } from '../adapters/crm-api-publica.repository.js';
import { lerTextosDosNegociosAbertos } from '../adapters/crm-status-publico.repository.js';
import { SITUACOES_DO_STATUS_PUBLICO as SITUACOES } from '../constants/api-publica.js';
import { statusPublicoDaPessoa } from './api-publica-status.service.js';

vi.mock('#core/db/tenantClient.js', () => ({ getTenantClient: vi.fn() }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../adapters/crm-api-publica.repository.js', () => ({
  buscarPessoasPorChaveDeTelefone: vi.fn(),
}));

vi.mock('../adapters/crm-status-publico.repository.js', () => ({
  lerTextosDosNegociosAbertos: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const PESSOA = '00000000-0000-4000-8000-000000000002';
const pedido = { pessoaId: PESSOA, telefone: '(48) 99999-0000' };
const textos = (...valores) => valores.map((texto) => ({ texto }));

beforeEach(() => {
  vi.resetAllMocks();
  moduloAtivo.mockResolvedValue(true);
  buscarPessoasPorChaveDeTelefone.mockResolvedValue([PESSOA]);
});

describe('statusPublicoDaPessoa', () => {
  it('um negócio com texto: informado, sem espaços nas bordas', async () => {
    lerTextosDosNegociosAbertos.mockResolvedValue(textos('  Em produção '));

    await expect(statusPublicoDaPessoa(TENANT, pedido)).resolves.toEqual({
      situacao: SITUACOES.INFORMADO,
      texto: 'Em produção',
    });

    expect(lerTextosDosNegociosAbertos).toHaveBeenCalledWith(TENANT, PESSOA);
  });

  it('vários com o mesmo texto: informado', async () => {
    lerTextosDosNegociosAbertos.mockResolvedValue(textos('A', 'A'));

    await expect(statusPublicoDaPessoa(TENANT, pedido)).resolves.toMatchObject({
      situacao: SITUACOES.INFORMADO,
    });
  });

  it.each([
    ['um sem texto', textos(null), SITUACOES.SEM_TEXTO],
    ['textos diferentes', textos('A', 'B'), SITUACOES.VARIOS_NEGOCIOS],
    ['um deles sem texto', textos('A', ''), SITUACOES.VARIOS_NEGOCIOS],
    ['nenhum negócio aberto', [], SITUACOES.SEM_NEGOCIO],
  ])('%s: sem texto na resposta', async (_nome, linhas, situacao) => {
    lerTextosDosNegociosAbertos.mockResolvedValue(linhas);

    await expect(statusPublicoDaPessoa(TENANT, pedido)).resolves.toEqual({
      situacao,
      texto: null,
    });
  });

  it('telefone de outra pessoa: sem_negocio e nenhum texto é lido', async () => {
    buscarPessoasPorChaveDeTelefone.mockResolvedValue(['outra']);

    await expect(statusPublicoDaPessoa(TENANT, pedido)).resolves.toEqual({
      situacao: SITUACOES.SEM_NEGOCIO,
      texto: null,
    });

    expect(lerTextosDosNegociosAbertos).not.toHaveBeenCalled();
  });

  it('sem telefone ou CRM desligado: sem_negocio sem ler', async () => {
    await expect(
      statusPublicoDaPessoa(TENANT, { pessoaId: PESSOA, telefone: null }),
    ).resolves.toMatchObject({ situacao: SITUACOES.SEM_NEGOCIO });

    moduloAtivo.mockResolvedValue(false);

    await expect(statusPublicoDaPessoa(TENANT, pedido)).resolves.toMatchObject({
      situacao: SITUACOES.SEM_NEGOCIO,
    });

    expect(buscarPessoasPorChaveDeTelefone).not.toHaveBeenCalled();
  });

  it('id de pessoa inválido: 400', async () => {
    await expect(statusPublicoDaPessoa(TENANT, { ...pedido, pessoaId: 'x' })).rejects.toMatchObject(
      { statusCode: HTTP_STATUS.BAD_REQUEST },
    );
  });
});
