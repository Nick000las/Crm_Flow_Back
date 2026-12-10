import { afterEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarPreferencias,
  mesclarPreferencias,
} from '../repositories/preferencias.repository.js';
import {
  atualizarPreferencias,
  completarComPadroes,
  obterPreferencias,
} from './preferencias.service.js';

vi.mock('../repositories/preferencias.repository.js', () => ({
  buscarPreferencias: vi.fn(),
  mesclarPreferencias: vi.fn(),
}));

const contexto = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
};

const PADRAO = { menu: { recolhido: false, gruposAbertos: [] } };

afterEach(() => {
  vi.clearAllMocks();
});

describe('obterPreferencias', () => {
  it('devolve os padrões para quem nunca salvou', async () => {
    vi.mocked(buscarPreferencias).mockResolvedValue({
      ativo: true,
      role: 'OPERADOR',
      preferencias: {},
    });

    await expect(obterPreferencias(contexto)).resolves.toEqual(PADRAO);
    expect(buscarPreferencias).toHaveBeenCalledWith(contexto);
  });

  it('completa com o padrão só o campo que falta', async () => {
    vi.mocked(buscarPreferencias).mockResolvedValue({
      ativo: true,
      role: 'DONO',
      preferencias: { menu: { recolhido: true } },
    });

    await expect(obterPreferencias(contexto)).resolves.toEqual({
      menu: { recolhido: true, gruposAbertos: [] },
    });
  });

  it.each([
    ['usuário fora do tenant (RLS)', null],
    ['usuário inativo', { ativo: false, role: 'OPERADOR', preferencias: {} }],
    ['papel sem JWT (BOT)', { ativo: true, role: 'BOT', preferencias: {} }],
  ])('responde 401 para %s', async (_caso, usuario) => {
    vi.mocked(buscarPreferencias).mockResolvedValue(usuario);

    await expect(obterPreferencias(contexto)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTH_USER_INACTIVE,
    });
  });

  it('responde 403 a token sem tenant, sem consultar o banco', async () => {
    await expect(obterPreferencias({ ...contexto, tenantId: null })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
    });

    expect(buscarPreferencias).not.toHaveBeenCalled();
  });
});

describe('atualizarPreferencias', () => {
  it('grava no usuário do contexto e devolve o resultado completo', async () => {
    vi.mocked(mesclarPreferencias).mockResolvedValue({
      preferencias: { menu: { gruposAbertos: ['crm'] } },
    });

    const alteracoes = { menu: { gruposAbertos: ['crm'] } };

    await expect(atualizarPreferencias({ ...contexto, alteracoes })).resolves.toEqual({
      menu: { recolhido: false, gruposAbertos: ['crm'] },
    });

    expect(mesclarPreferencias).toHaveBeenCalledWith({ ...contexto, alteracoes });
  });

  it('responde 401 quando nenhuma linha foi gravada', async () => {
    vi.mocked(mesclarPreferencias).mockResolvedValue(null);

    await expect(
      atualizarPreferencias({ ...contexto, alteracoes: { menu: { recolhido: true } } }),
    ).rejects.toMatchObject({ code: ERROR_CODES.AUTH_USER_INACTIVE });
  });

  it('responde 403 a token sem tenant, sem gravar', async () => {
    await expect(
      atualizarPreferencias({ ...contexto, tenantId: null, alteracoes: { menu: {} } }),
    ).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });

    expect(mesclarPreferencias).not.toHaveBeenCalled();
  });
});

describe('completarComPadroes', () => {
  it.each([
    ['nulo', null],
    ['lista', []],
    ['menu que não é objeto', { menu: 'aberto' }],
    ['campos com tipo errado', { menu: { recolhido: 'sim', gruposAbertos: [true] } }],
  ])('volta ao padrão quando o salvo é %s', (_caso, salvo) => {
    expect(completarComPadroes(salvo)).toEqual(PADRAO);
  });

  it('não devolve a lista constante do padrão (mutação não vaza)', () => {
    const resultado = completarComPadroes({});

    resultado.menu.gruposAbertos.push('crm');

    expect(completarComPadroes({}).menu.gruposAbertos).toEqual([]);
  });
});
