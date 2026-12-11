import { beforeEach, describe, expect, it, vi } from 'vitest';

import { garantirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { atualizarEtapas } from '../adapters/crm-options.repository.js';
import { CATEGORIAS_STATUS } from '../constants.js';
import {
  definirParametrosDaEtapa,
  definirParametrosDasEtapas,
} from './etapa-parametros.service.js';
import { invalidarSchemaCampos } from './field-schema.service.js';

vi.mock('../adapters/crm-options.repository.js', () => ({
  atualizarEtapas: vi.fn(async (_tenantId, linhas) => linhas),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ garantirFeature: vi.fn() }));
vi.mock('./field-schema.service.js', () => ({ invalidarSchemaCampos: vi.fn() }));

const TENANT = 'tenant-1';
const PIPELINE = 'pipeline-1';
const DIAS = 3;
const PROBABILIDADE = 40;
const ACIMA_DO_MAXIMO_DIAS = 366;
const ACIMA_DE_CEM = 101;
const ABERTA = { id: 'e1', key: 'novo', label: 'Novo', category: CATEGORIAS_STATUS.ABERTO };
const GANHO = { id: 'e2', key: 'ganho', label: 'Ganho', category: CATEGORIAS_STATUS.GANHO };
const PERDIDO = { id: 'e3', key: 'perdido', label: 'Perdido', category: CATEGORIAS_STATUS.PERDIDO };

beforeEach(() => vi.clearAllMocks());

describe('definirParametrosDaEtapa (S2-010)', () => {
  it('grava só os campos presentes, num UPDATE, e invalida o schema', async () => {
    await definirParametrosDaEtapa(
      TENANT,
      { etapa: ABERTA, probabilidadePadrao: PROBABILIDADE },
      { pipelineId: PIPELINE },
    );

    expect(atualizarEtapas).toHaveBeenCalledTimes(1);

    expect(atualizarEtapas).toHaveBeenCalledWith(
      TENANT,
      [{ id: ABERTA.id, probabilidadePadrao: PROBABILIDADE, staleDays: undefined }],
      PIPELINE,
    );

    expect(garantirFeature).not.toHaveBeenCalled();
    expect(invalidarSchemaCampos).toHaveBeenCalledWith(TENANT);
  });

  it('dias (inclusive null) conferem a flag uma vez só, mesmo em várias etapas', async () => {
    await definirParametrosDasEtapas(TENANT, [
      { etapa: ABERTA, staleDays: DIAS },
      { etapa: GANHO, staleDays: null },
    ]);

    expect(garantirFeature).toHaveBeenCalledTimes(1);
    expect(garantirFeature).toHaveBeenCalledWith(TENANT, 'crm.inatividade');
    expect(atualizarEtapas).toHaveBeenCalledTimes(1);
  });

  it('sem a flag → 403 e nada é gravado', async () => {
    const semFlag = Object.assign(new Error('flag'), { statusCode: HTTP_STATUS.FORBIDDEN });

    vi.mocked(garantirFeature).mockRejectedValueOnce(semFlag);

    await expect(definirParametrosDaEtapa(TENANT, { etapa: ABERTA, staleDays: DIAS })).rejects.toBe(
      semFlag,
    );

    expect(atualizarEtapas).not.toHaveBeenCalled();
  });

  it('valida 1 a 365 dias, 0 a 100 e só etapa aberta esfria', async () => {
    const casos = [
      [{ etapa: ABERTA, staleDays: 0 }, 'staleDays'],
      [{ etapa: ABERTA, staleDays: ACIMA_DO_MAXIMO_DIAS }, 'staleDays'],
      [{ etapa: GANHO, staleDays: DIAS }, 'staleDays'],
      [{ etapa: ABERTA, probabilidadePadrao: ACIMA_DE_CEM }, 'probabilidadePadrao'],
      [{ etapa: GANHO, probabilidadePadrao: PROBABILIDADE }, 'probabilidadePadrao'],
      [{ etapa: PERDIDO, probabilidadePadrao: PROBABILIDADE }, 'probabilidadePadrao'],
    ];

    for (const [alteracao, campo] of casos) {
      await expect(definirParametrosDaEtapa(TENANT, alteracao)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        fields: { [campo]: expect.any(Array) },
      });
    }

    expect(atualizarEtapas).not.toHaveBeenCalled();
  });

  it('valida todas antes de gravar qualquer uma', async () => {
    await expect(
      definirParametrosDasEtapas(TENANT, [
        { etapa: ABERTA, staleDays: DIAS },
        { etapa: GANHO, staleDays: DIAS, campo: 'status.ganho' },
      ]),
    ).rejects.toMatchObject({
      fields: { 'status.ganho': [expect.stringContaining('não esfria')] },
    });

    expect(atualizarEtapas).not.toHaveBeenCalled();
  });

  it('aberto → ganho limpa os dias na mesma gravação, sem exigir a flag', async () => {
    await definirParametrosDaEtapa(TENANT, {
      etapa: ABERTA,
      demais: { category: CATEGORIAS_STATUS.GANHO },
    });

    expect(atualizarEtapas.mock.calls[0][1][0]).toMatchObject({
      category: CATEGORIAS_STATUS.GANHO,
      staleDays: null,
    });

    expect(garantirFeature).not.toHaveBeenCalled();
  });

  it('renomear não mexe nos dias nem na probabilidade', async () => {
    await definirParametrosDaEtapa(TENANT, { etapa: ABERTA, demais: { label: 'Triagem' } });

    const [linha] = atualizarEtapas.mock.calls[0][1];

    expect(linha.staleDays).toBeUndefined();
    expect(linha.probabilidadePadrao).toBeUndefined();
  });
});
