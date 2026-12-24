/**
 * @file Testes da autorização no socket `/atendimento` (C12), com repository e gates simulados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';

import { buscarUsuarioDaConexao } from '../adapters/tempo-real.repository.js';
import { ERROS_DO_SOCKET } from '../constants.js';
import { autenticarConexao } from './conexao.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));
vi.mock('../adapters/tempo-real.repository.js', () => ({ buscarUsuarioDaConexao: vi.fn() }));

const IDENTIDADE = { tenantId: 't', userId: 'u', role: 'DONO', exp: 1 };

beforeEach(() => {
  vi.resetAllMocks();
  buscarUsuarioDaConexao.mockResolvedValue({ role: 'OPERADOR' });
  moduloAtivo.mockResolvedValue(true);
  featureAtiva.mockResolvedValue(true);
});

describe('autenticarConexao', () => {
  it('devolve o papel atual do banco, não o do token', async () => {
    await expect(autenticarConexao(IDENTIDADE)).resolves.toEqual({
      ...IDENTIDADE,
      role: 'OPERADOR',
    });
  });

  it.each([
    ['papel do token fora do inbox', { role: 'BOT' }, () => {}],
    [
      'usuário inativo ou de outro tenant',
      {},
      () => buscarUsuarioDaConexao.mockResolvedValue(null),
    ],
    [
      'papel atual fora do inbox',
      {},
      () => buscarUsuarioDaConexao.mockResolvedValue({ role: 'BOT' }),
    ],
    ['módulo desligado', {}, () => moduloAtivo.mockResolvedValue(false)],
    ['flag desligada', {}, () => featureAtiva.mockResolvedValue(false)],
  ])('%s: proibido', async (_, troca, preparar) => {
    preparar();

    await expect(autenticarConexao({ ...IDENTIDADE, ...troca })).rejects.toMatchObject({
      code: ERROS_DO_SOCKET.PROIBIDO,
    });
  });
});
