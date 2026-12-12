import { beforeEach, describe, expect, it, vi } from 'vitest';

import { garantirFeature } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { CRM_FEATURES } from '../constants.js';
import { listarItensDoCatalogo } from './api-publica-catalogo.service.js';
import { listarItensDoCatalogoPorTenant } from './catalogo-estruturado.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: vi.fn(),
  garantirFeature: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('./catalogo-estruturado.service.js', () => ({
  listarItensDoCatalogoPorTenant: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT_ID = '00000000-0000-4000-8000-000000000002';
const ITEM = '00000000-0000-4000-8000-000000000008';
const ator = { tenantId: TENANT, usuarioId: BOT_ID, papel: ROLES.BOT, origem: 'bot' };

beforeEach(() => {
  vi.clearAllMocks();
  moduloAtivo.mockResolvedValue(true);
  garantirFeature.mockResolvedValue(undefined);
  listarItensDoCatalogoPorTenant.mockResolvedValue([{ id: ITEM }]);
});

describe('listarItensDoCatalogo (API pública)', () => {
  it('ator inválido: 400 e nada é consultado', async () => {
    await expect(listarItensDoCatalogo({ ...ator, tenantId: 'x' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { tenantId: [expect.any(String)] },
    });

    expect(listarItensDoCatalogoPorTenant).not.toHaveBeenCalled();
  });

  it('CRM desligado: 403 MODULE_NOT_ENABLED', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(listarItensDoCatalogo(ator)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.MODULE_NOT_ENABLED,
    });

    expect(listarItensDoCatalogoPorTenant).not.toHaveBeenCalled();
  });

  it('flag desligada: 403 FEATURE_NOT_ENABLED, sem consultar', async () => {
    garantirFeature.mockRejectedValueOnce(
      Object.assign(new Error('desligada'), {
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FEATURE_NOT_ENABLED,
      }),
    );

    await expect(listarItensDoCatalogo(ator)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FEATURE_NOT_ENABLED,
    });

    expect(garantirFeature).toHaveBeenCalledWith(TENANT, CRM_FEATURES.CATALOGO);
    expect(listarItensDoCatalogoPorTenant).not.toHaveBeenCalled();
  });

  it('sem entrada: ativos true e ids indefinido', async () => {
    expect(await listarItensDoCatalogo(ator)).toEqual({ itens: [{ id: ITEM }] });

    expect(listarItensDoCatalogoPorTenant).toHaveBeenCalledWith(TENANT, {
      ids: undefined,
      ativos: true,
    });
  });

  it('repassa ids e ativos false', async () => {
    await listarItensDoCatalogo(ator, { ids: [ITEM], ativos: false });

    expect(listarItensDoCatalogoPorTenant).toHaveBeenCalledWith(TENANT, {
      ids: [ITEM],
      ativos: false,
    });
  });

  it('ids não-uuid: 400 no campo ids.0', async () => {
    await expect(listarItensDoCatalogo(ator, { ids: ['abc'] })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { 'ids.0': [expect.any(String)] },
    });

    expect(listarItensDoCatalogoPorTenant).not.toHaveBeenCalled();
  });
});
