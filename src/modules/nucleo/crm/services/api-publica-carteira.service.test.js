import { beforeEach, describe, expect, it, vi } from 'vitest';

import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { lerResponsaveisDaPessoa } from '../adapters/crm-carteira.repository.js';
import { ORIGENS_DA_CARTEIRA, responsavelDaCarteira } from './api-publica-carteira.service.js';

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));
vi.mock('../adapters/crm-carteira.repository.js', () => ({ lerResponsaveisDaPessoa: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const PESSOA = '00000000-0000-4000-8000-000000000002';
const DONO_DO_NEGOCIO = '00000000-0000-4000-8000-000000000003';
const RESPONSAVEL = '00000000-0000-4000-8000-000000000004';

beforeEach(() => {
  vi.resetAllMocks();
  moduloAtivo.mockResolvedValue(true);
});

describe('responsavelDaCarteira', () => {
  it('o dono do negócio aberto vale antes do responsável da pessoa', async () => {
    lerResponsaveisDaPessoa.mockResolvedValue({
      donoDoNegocioId: DONO_DO_NEGOCIO,
      responsavelDaPessoaId: RESPONSAVEL,
    });

    await expect(responsavelDaCarteira(TENANT, PESSOA)).resolves.toEqual({
      usuarioId: DONO_DO_NEGOCIO,
      origem: ORIGENS_DA_CARTEIRA.NEGOCIO,
    });

    expect(lerResponsaveisDaPessoa).toHaveBeenCalledWith(TENANT, PESSOA);
  });

  it('sem dono de negócio, o responsável da pessoa', async () => {
    lerResponsaveisDaPessoa.mockResolvedValue({
      donoDoNegocioId: null,
      responsavelDaPessoaId: RESPONSAVEL,
    });

    await expect(responsavelDaCarteira(TENANT, PESSOA)).resolves.toEqual({
      usuarioId: RESPONSAVEL,
      origem: ORIGENS_DA_CARTEIRA.PESSOA,
    });
  });

  it('sem nenhum responsável: null', async () => {
    lerResponsaveisDaPessoa.mockResolvedValue({
      donoDoNegocioId: null,
      responsavelDaPessoaId: null,
    });

    await expect(responsavelDaCarteira(TENANT, PESSOA)).resolves.toBeNull();
  });

  it('CRM não contratado: null sem ler o banco', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(responsavelDaCarteira(TENANT, PESSOA)).resolves.toBeNull();
    expect(lerResponsaveisDaPessoa).not.toHaveBeenCalled();
  });

  it('id de pessoa inválido: 400', async () => {
    await expect(responsavelDaCarteira(TENANT, 'x')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
    });

    expect(lerResponsaveisDaPessoa).not.toHaveBeenCalled();
  });
});
