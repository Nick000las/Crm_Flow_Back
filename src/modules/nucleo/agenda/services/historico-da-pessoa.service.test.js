/* eslint-disable no-magic-numbers -- códigos HTTP e quantidades literais nos casos */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { obterApiPublica } from '#core/registry/modules.js';

import { listarReservasDaPessoaParaHistorico } from '../adapters/agenda-reservas-da-pessoa.repository.js';
import { listarEventosDeReservasDaPessoa } from './historico-da-pessoa.service.js';

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));

vi.mock('../adapters/agenda-reservas-da-pessoa.repository.js', () => ({
  listarReservasDaPessoaParaHistorico: vi.fn(),
}));

const pessoaVisivelParaOPapel = vi.fn();
const consulta = { papel: 'OPERADOR', quantos: 10, cursor: null };

beforeEach(() => {
  vi.clearAllMocks();
  obterApiPublica.mockReturnValue({ pessoaVisivelParaOPapel });
});

describe('reservas da pessoa na linha do tempo', () => {
  it('pessoa oculta ao papel → 404, sem ler reservas', async () => {
    pessoaVisivelParaOPapel.mockResolvedValue(false);

    await expect(listarEventosDeReservasDaPessoa('t', 'p', consulta)).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(listarReservasDaPessoaParaHistorico).not.toHaveBeenCalled();
  });

  it('pessoa visível: repassa o tenant, o limite e o cursor', async () => {
    pessoaVisivelParaOPapel.mockResolvedValue(true);
    listarReservasDaPessoaParaHistorico.mockResolvedValue([{ id: 'r' }]);

    await expect(listarEventosDeReservasDaPessoa('t', 'p', consulta)).resolves.toEqual([
      { id: 'r' },
    ]);

    expect(listarReservasDaPessoaParaHistorico).toHaveBeenCalledWith('t', 'p', {
      quantos: 10,
      cursor: null,
    });
  });
});
