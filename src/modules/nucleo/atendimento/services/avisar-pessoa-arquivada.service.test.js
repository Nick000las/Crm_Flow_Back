/**
 * @file Testes do aviso de pessoa arquivada (S1-B11): só a recusa 409 `pessoa_arquivada` do CRM
 * vira `aviso` no inbox, uma vez por conversa não resolvida da pessoa, e nada lança.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError, erroDeConflito } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  avisarPessoaArquivada,
  avisarSeRecusadaPorPessoaArquivada,
  ehRecusaPorPessoaArquivada,
} from './avisar-pessoa-arquivada.service.js';

const mocks = vi.hoisted(() => ({
  avisarConversa: vi.fn(),
  listarConversasAbertasDaPessoa: vi.fn(),
}));

vi.mock('../inbox/tempo-real.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarConversa: mocks.avisarConversa,
}));

vi.mock('../adapters/conversas-da-pessoa.repository.js', () => ({
  listarConversasAbertasDaPessoa: mocks.listarConversasAbertasDaPessoa,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const PESSOA = '00000000-0000-4000-8000-000000000003';
const CONVERSA_A = '00000000-0000-4000-8000-0000000000c1';
const CONVERSA_B = '00000000-0000-4000-8000-0000000000c2';
const CONVERSAS = 2;

/** O 409 que o CRM devolve (C3 v2). */
function recusa(motivo) {
  const erro = erroDeConflito('lead', 'texto');

  erro.details = { motivo };

  return erro;
}

beforeEach(() => {
  mocks.avisarConversa.mockResolvedValue(undefined);
  mocks.listarConversasAbertasDaPessoa.mockResolvedValue([CONVERSA_A, CONVERSA_B]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ehRecusaPorPessoaArquivada', () => {
  it('só o 409 com motivo pessoa_arquivada', () => {
    expect(ehRecusaPorPessoaArquivada(recusa('pessoa_arquivada'))).toBe(true);
    expect(ehRecusaPorPessoaArquivada(recusa('pessoa_anonimizada'))).toBe(false);
    expect(ehRecusaPorPessoaArquivada(erroDeConflito('lead', 'sem details'))).toBe(false);

    expect(
      ehRecusaPorPessoaArquivada(
        new AppError({
          statusCode: HTTP_STATUS.FORBIDDEN,
          code: ERROR_CODES.FORBIDDEN,
          message: 'x',
          details: { motivo: 'pessoa_arquivada' },
        }),
      ),
    ).toBe(false);

    expect(ehRecusaPorPessoaArquivada(new Error('rede'))).toBe(false);
  });
});

describe('avisarPessoaArquivada', () => {
  it('avisa cada conversa não resolvida da pessoa com o código fixo', async () => {
    await avisarPessoaArquivada(TENANT, PESSOA);

    expect(mocks.listarConversasAbertasDaPessoa).toHaveBeenCalledWith(TENANT, PESSOA);
    expect(mocks.avisarConversa).toHaveBeenCalledTimes(CONVERSAS);

    expect(mocks.avisarConversa).toHaveBeenCalledWith(TENANT, CONVERSA_A, 'aviso', {
      codigo: 'pessoa_arquivada',
    });

    expect(mocks.avisarConversa).toHaveBeenCalledWith(TENANT, CONVERSA_B, 'aviso', {
      codigo: 'pessoa_arquivada',
    });
  });

  it('pessoa sem conversa: nada a avisar', async () => {
    mocks.listarConversasAbertasDaPessoa.mockResolvedValue([]);
    await avisarPessoaArquivada(TENANT, PESSOA);
    expect(mocks.avisarConversa).not.toHaveBeenCalled();
  });

  it('falha na busca vira log com ids e não lança', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});

    mocks.listarConversasAbertasDaPessoa.mockRejectedValue(new Error('banco, texto interno'));

    await expect(avisarPessoaArquivada(TENANT, PESSOA)).resolves.toBeUndefined();

    const log = erro.mock.calls.flat().join(' ');

    expect(log).toContain(PESSOA);
    expect(log).not.toContain('texto interno');
  });

  it('falha do aviso não lança', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.avisarConversa.mockRejectedValue(new Error('redis'));
    await expect(avisarPessoaArquivada(TENANT, PESSOA)).resolves.toBeUndefined();
  });
});

describe('avisarSeRecusadaPorPessoaArquivada', () => {
  it('recusa por arquivada: avisa e devolve true', async () => {
    expect(
      await avisarSeRecusadaPorPessoaArquivada(recusa('pessoa_arquivada'), TENANT, PESSOA),
    ).toBe(true);

    expect(mocks.avisarConversa).toHaveBeenCalledTimes(CONVERSAS);
  });

  it('outro erro: não avisa e devolve false', async () => {
    expect(
      await avisarSeRecusadaPorPessoaArquivada(recusa('pessoa_anonimizada'), TENANT, PESSOA),
    ).toBe(false);

    expect(await avisarSeRecusadaPorPessoaArquivada(new Error('x'), TENANT, PESSOA)).toBe(false);
    expect(mocks.avisarConversa).not.toHaveBeenCalled();
  });
});
