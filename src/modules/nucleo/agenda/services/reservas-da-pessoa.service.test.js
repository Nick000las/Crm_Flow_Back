/* eslint-disable no-magic-numbers -- valores literais nos casos */
/**
 * @file Testes de `reservasAtivasDaPessoa` (C14, S2-B05) com o repository simulado: validação do
 * pedido, teto do limite e o dia e a hora no relógio do negócio.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ERROR_CODES } from '#shared/http/error-codes.js';

import { listarProximasDaPessoa } from '../adapters/agenda-reservas-da-pessoa.repository.js';
import { fusoDoTenant } from './disponibilidade.service.js';
import { reservasAtivasDaPessoa } from './reservas-da-pessoa.service.js';

vi.mock('../adapters/agenda-reservas-da-pessoa.repository.js', () => ({
  listarProximasDaPessoa: vi.fn(),
}));

vi.mock('./disponibilidade.service.js', () => ({ fusoDoTenant: vi.fn() }));

const PESSOA = '00000000-0000-4000-8000-0000000000a1';
const AGORA = new Date('2030-01-01T00:00:00Z');

beforeEach(() => {
  vi.resetAllMocks();
  fusoDoTenant.mockResolvedValue('America/Sao_Paulo');
  listarProximasDaPessoa.mockResolvedValue([]);
});

describe('reservasAtivasDaPessoa', () => {
  it('entrega o dia e a hora no fuso do negócio, mesmo virando o dia em UTC', async () => {
    listarProximasDaPessoa.mockResolvedValue([
      {
        id: 'r',
        inicio: '2030-01-11T01:30:00Z',
        fim: '2030-01-11T02:00:00Z',
        estado: 'confirmada',
        expira_em: null,
      },
    ]);

    const { itens } = await reservasAtivasDaPessoa('t', { pessoaId: PESSOA }, { agora: AGORA });

    expect(itens[0]).toMatchObject({ data: '2030-01-10', hora: '22:30', expiraEm: null });
  });

  it.each([
    [undefined, 10],
    [3, 3],
    [500, 50],
  ])('limite %s vira %s', async (limite, esperado) => {
    await reservasAtivasDaPessoa('t', { pessoaId: PESSOA, limite }, { agora: AGORA });

    expect(listarProximasDaPessoa).toHaveBeenCalledWith('t', PESSOA, {
      agora: AGORA,
      limite: esperado,
    });
  });

  it.each([
    { pessoaId: 'abc' },
    { pessoaId: PESSOA, limite: 0 },
    { pessoaId: PESSOA, limite: 1.5 },
  ])('pedido inválido %o: erro de campo, sem ler', async (pedido) => {
    await expect(reservasAtivasDaPessoa('t', pedido)).rejects.toMatchObject({
      code: ERROR_CODES.VALIDATION_ERROR,
    });

    expect(listarProximasDaPessoa).not.toHaveBeenCalled();
  });
});
