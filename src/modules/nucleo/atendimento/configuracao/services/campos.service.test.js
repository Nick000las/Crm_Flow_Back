/**
 * @file CFG-05 (S1-G03): só campos liberados ao Assistente aparecem e podem ser gravados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invalidarContextoDoNegocio } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { lerCamposMarcados, substituirCamposMarcados } from '../adapters/campos.repository.js';
import { definirCamposDoBot, obterCamposDoBot } from './campos.service.js';

const crm = vi.hoisted(() => ({
  listarCamposColetaveis: vi.fn(),
  featureAtiva: vi.fn(),
  buscarUsuarioBot: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ listarCamposColetaveis: crm.listarCamposColetaveis }),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: crm.featureAtiva }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: crm.buscarUsuarioBot }));

vi.mock('../adapters/campos.repository.js', () => ({
  lerCamposMarcados: vi.fn(),
  substituirCamposMarcados: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/conhecimento/contexto.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  invalidarContextoDoNegocio: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT = '00000000-0000-4000-8000-0000000000b0';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';

const liberado = (chave, rotulo) => ({
  chave,
  rotulo,
  tipo: 'texto',
  sensivel: false,
  opcoes: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  crm.featureAtiva.mockResolvedValue(true);
  crm.buscarUsuarioBot.mockResolvedValue(BOT);

  crm.listarCamposColetaveis.mockResolvedValue({
    podeGravar: true,
    campos: [liberado('nome', 'Nome'), liberado('empresa', 'Empresa')],
  });

  lerCamposMarcados.mockResolvedValue([
    { chave: 'empresa', obrigatorio: true },
    // marcado antes, revogado depois no CRM
    { chave: 'cpf', obrigatorio: true },
  ]);
});

describe('obterCamposDoBot', () => {
  it('só aparecem os liberados, com o que está marcado; o revogado some', async () => {
    const { campos, motivo, podeGravar } = await obterCamposDoBot(TENANT);

    expect(motivo).toBeNull();
    expect(podeGravar).toBe(true);

    expect(campos.map((c) => [c.chave, c.coletar, c.obrigatorio])).toEqual([
      ['nome', false, false],
      ['empresa', true, true],
    ]);

    expect(crm.listarCamposColetaveis).toHaveBeenCalledWith({
      tenantId: TENANT,
      usuarioId: BOT,
      papel: 'BOT',
      origem: 'bot',
    });
  });

  it('Assistente desligado: sem campos e com o motivo, sem chamar o CRM', async () => {
    crm.featureAtiva.mockResolvedValue(false);

    expect(await obterCamposDoBot(TENANT)).toMatchObject({
      motivo: 'assistente_desligado',
      campos: [],
    });

    expect(crm.listarCamposColetaveis).not.toHaveBeenCalled();
  });
});

describe('definirCamposDoBot', () => {
  it('grava só liberados e invalida o contexto', async () => {
    const campos = [{ chave: 'nome', obrigatorio: false }];

    await definirCamposDoBot(TENANT, { campos, usuarioId: USUARIO });

    expect(substituirCamposMarcados).toHaveBeenCalledWith(TENANT, { campos, usuarioId: USUARIO });
    expect(invalidarContextoDoNegocio).toHaveBeenCalledWith(TENANT);
  });

  it('campo não liberado: 400 em `campos`, nada é gravado', async () => {
    await expect(
      definirCamposDoBot(TENANT, {
        campos: [{ chave: 'cpf', obrigatorio: true }],
        usuarioId: USUARIO,
      }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { campos: expect.any(Array) },
    });

    expect(substituirCamposMarcados).not.toHaveBeenCalled();
  });

  it('lista vazia grava mesmo sem consultar o que está liberado', async () => {
    crm.featureAtiva.mockResolvedValue(false);

    await definirCamposDoBot(TENANT, { campos: [], usuarioId: USUARIO });

    expect(substituirCamposMarcados).toHaveBeenCalled();
  });
});
