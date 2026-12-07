/**
 * @file CFG-05: o que o bot coleta é o marcado e ainda liberado no CRM.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { camposQueOBotColeta, lerCamposLiberadosAoBot } from './campos-do-crm.js';

const mocks = vi.hoisted(() => ({
  listarCamposColetaveis: vi.fn(),
  featureAtiva: vi.fn(),
  buscarUsuarioBot: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ listarCamposColetaveis: mocks.listarCamposColetaveis }),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const MARCADOS = [
  { chave: 'empresa', obrigatorio: true },
  { chave: 'cpf', obrigatorio: true },
];
const EMPRESA = {
  chave: 'empresa',
  rotulo: 'Empresa',
  tipo: 'texto',
  sensivel: false,
  opcoes: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.buscarUsuarioBot.mockResolvedValue('00000000-0000-4000-8000-0000000000b0');
  mocks.listarCamposColetaveis.mockResolvedValue({ podeGravar: true, campos: [EMPRESA] });
});

describe('camposQueOBotColeta', () => {
  it('entrega só o marcado que segue liberado', async () => {
    expect(await camposQueOBotColeta(TENANT, MARCADOS)).toEqual([
      { chave: 'empresa', rotulo: 'Empresa', tipo: 'texto', obrigatorio: true, opcoes: null },
    ]);
  });

  it('nada marcado: não consulta o CRM', async () => {
    expect(await camposQueOBotColeta(TENANT, [])).toEqual([]);
    expect(mocks.listarCamposColetaveis).not.toHaveBeenCalled();
  });

  it('sem a ação de editar pessoas: o bot não pede nada', async () => {
    mocks.listarCamposColetaveis.mockResolvedValue({ podeGravar: false, campos: [EMPRESA] });

    expect(await camposQueOBotColeta(TENANT, MARCADOS)).toEqual([]);
  });

  it('CRM com falha: lista vazia, sem lançar', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.listarCamposColetaveis.mockRejectedValue(new Error('banco fora'));

    expect(await camposQueOBotColeta(TENANT, MARCADOS)).toEqual([]);
  });
});

describe('lerCamposLiberadosAoBot', () => {
  it('CRM não contratado (AppError): motivo, sem lançar', async () => {
    mocks.listarCamposColetaveis.mockRejectedValue(
      new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'MODULE_NOT_ENABLED', message: 'x' }),
    );

    expect(await lerCamposLiberadosAoBot(TENANT)).toEqual({
      motivo: 'crm_indisponivel',
      podeGravar: false,
      campos: [],
    });
  });

  it('erro de infraestrutura sobe', async () => {
    mocks.listarCamposColetaveis.mockRejectedValue(new Error('banco fora'));

    await expect(lerCamposLiberadosAoBot(TENANT)).rejects.toThrow('banco fora');
  });
});
