/**
 * @file Testes dos campos do CRM para variável de template: sempre com o ator BOT; sem CRM, sem
 * bot ou sem permissão, lista vazia. Registro e usuário bot simulados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { listarCamposDoTemplate } from './campos.service.js';

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT = '00000000-0000-4000-8000-0000000000b1';
const listarCamposLegiveis = vi.fn();

const erro = (statusCode) =>
  new AppError({ statusCode, code: ERROR_CODES.FORBIDDEN, message: 'x' });

beforeEach(() => {
  vi.resetAllMocks();
  obterApiPublica.mockReturnValue({ listarCamposLegiveis });
  buscarUsuarioBot.mockResolvedValue(BOT);
  listarCamposLegiveis.mockResolvedValue({ campos: [] });
});

describe('listarCamposDoTemplate', () => {
  it('lê com o ator BOT e fica só com os tipos que viram texto', async () => {
    listarCamposLegiveis.mockResolvedValue({
      campos: [
        { chave: 'cidade', tipo: 'texto' },
        { chave: 'foto', tipo: 'arquivo' },
      ],
    });

    expect(await listarCamposDoTemplate(TENANT)).toEqual([{ chave: 'cidade', tipo: 'texto' }]);

    expect(listarCamposLegiveis).toHaveBeenCalledWith({
      tenantId: TENANT,
      usuarioId: BOT,
      papel: 'BOT',
      origem: 'bot',
    });
  });

  it.each([
    ['sem usuário bot', () => buscarUsuarioBot.mockResolvedValue(null)],
    [
      'sem o CRM registrado',
      () =>
        obterApiPublica.mockImplementation(() => {
          throw new Error('sem módulo');
        }),
    ],
    ['CRM sem a função', () => obterApiPublica.mockReturnValue({})],
    [
      'CRM não contratado (403)',
      () => listarCamposLegiveis.mockRejectedValue(erro(HTTP_STATUS.FORBIDDEN)),
    ],
  ])('%s → lista vazia', async (_caso, preparar) => {
    preparar();

    expect(await listarCamposDoTemplate(TENANT)).toEqual([]);
  });

  it('outro erro sobe', async () => {
    listarCamposLegiveis.mockRejectedValue(erro(HTTP_STATUS.SERVICE_UNAVAILABLE));

    await expect(listarCamposDoTemplate(TENANT)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    });
  });
});
