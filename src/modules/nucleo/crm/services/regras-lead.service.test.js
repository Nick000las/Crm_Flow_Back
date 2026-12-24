import { beforeEach, describe, expect, it, vi } from 'vitest';

import { featureAtiva } from '#core/tenant/feature-flags.js';

import { CRM_FEATURES } from '../constants.js';
import { customFieldsParaApi } from './field-schema.service.js';
import { leadParaApi, regrasAplicaveis } from './regras-lead.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('./field-schema.service.js', () => ({ customFieldsParaApi: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const ATIVA = { id: '1', ativo: true };

beforeEach(() => {
  vi.resetAllMocks();
});

describe('regrasAplicaveis', () => {
  it('flag desligada: nenhuma regra', async () => {
    featureAtiva.mockResolvedValue(false);

    await expect(regrasAplicaveis(TENANT, { regras: [ATIVA] })).resolves.toEqual([]);
    expect(featureAtiva).toHaveBeenCalledWith(TENANT, CRM_FEATURES.REGRAS);
  });

  it('só as ativas; schema sem regras dá lista vazia', async () => {
    featureAtiva.mockResolvedValue(true);

    await expect(
      regrasAplicaveis(TENANT, { regras: [ATIVA, { id: '2', ativo: false }] }),
    ).resolves.toEqual([ATIVA]);

    await expect(regrasAplicaveis(TENANT, {})).resolves.toEqual([]);
  });
});

describe('leadParaApi', () => {
  it('só os campos do schema com coluna, ausente vira null, mais os personalizados', () => {
    customFieldsParaApi.mockReturnValue({ cor: 'azul' });

    const definicoes = [{ id: 'd1', chave: 'cor' }];
    const campos = [
      { chave: 'nome', coluna: 'nome' },
      { chave: 'email', coluna: 'email' },
      { chave: 'virtual' },
    ];

    expect(
      leadParaApi(
        { nome: 'Teste', outra: 'x', custom_fields: { d1: 'azul' } },
        { campos, definicoes },
      ),
    ).toEqual({ nome: 'Teste', email: null, customFields: { cor: 'azul' } });

    expect(customFieldsParaApi).toHaveBeenCalledWith(definicoes, { d1: 'azul' });
  });

  it('sem custom_fields passa objeto vazio', () => {
    leadParaApi({}, { campos: [], definicoes: [] });

    expect(customFieldsParaApi).toHaveBeenCalledWith([], {});
  });
});
