import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { conferirRetencaoDoPedido, haRoteiroDeRetencao } from './retencao.service.js';

/** S3-F05 sem banco: quando há roteiro e a garantia de que uma falha nunca barra o cliente. */

const mocks = vi.hoisted(() => ({
  reservasAtivasDaPessoa: vi.fn(),
  registrarOferta: vi.fn(),
  listarOfertas: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ reservasAtivasDaPessoa: mocks.reservasAtivasDaPessoa }),
}));

vi.mock('../adapters/ofertas-de-retencao.repository.js', () => ({
  registrarOferta: mocks.registrarOferta,
  listarOfertas: mocks.listarOfertas,
}));

const REMARCAR = 'remarcar_agendamento';
const CANCELAR = 'cancelar_agendamento';
const PESSOA = randomUUID();
const RESERVA = {
  id: randomUUID(),
  pessoaId: PESSOA,
  recursoNome: 'Dra. Ana',
  inicio: '2030-03-06T13:00:00.000Z',
  data: '2030-03-06',
  hora: '10:00',
};
const autonomias = (cancelar, remarcar) =>
  new Map([
    [CANCELAR, cancelar],
    [REMARCAR, remarcar],
  ]);

const conferir = (extra = {}) =>
  conferirRetencaoDoPedido({
    tenantId: randomUUID(),
    conversa: { id: randomUUID(), pessoaId: PESSOA },
    rodadaId: randomUUID(),
    ferramenta: { nome: CANCELAR },
    entrada: { inicio: '2030-03-06T10:00' },
    autonomias: autonomias('sombra', 'sombra'),
    oferecidas: [CANCELAR, REMARCAR],
    gravar: true,
    ...extra,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.reservasAtivasDaPessoa.mockResolvedValue({ itens: [RESERVA] });
  mocks.registrarOferta.mockResolvedValue({ nova: true, rodadaId: null });
  mocks.listarOfertas.mockResolvedValue([]);
});

describe('roteiro de retenção', () => {
  it('só com cancelar e remarcar em uso', () => {
    expect(haRoteiroDeRetencao(autonomias('sombra', 'sombra'))).toBe(true);
    expect(haRoteiroDeRetencao(autonomias('sombra', 'bloqueado'))).toBe(false);
    expect(haRoteiroDeRetencao(autonomias('desligado', 'sombra'))).toBe(false);
    expect(haRoteiroDeRetencao(new Map([[CANCELAR, 'sombra']]))).toBe(false);
  });

  it('primeiro pedido: lança `retencao_oferecida`; no simulador, sem gravar', async () => {
    await expect(conferir()).rejects.toMatchObject({ codigo: 'retencao_oferecida' });
    expect(mocks.registrarOferta).toHaveBeenCalledTimes(1);

    await expect(conferir({ gravar: false })).rejects.toMatchObject({
      codigo: 'retencao_oferecida',
    });

    expect(mocks.registrarOferta).toHaveBeenCalledTimes(1);
  });

  it('falha ao ler a agenda ou ao gravar a oferta: o cancelamento segue', async () => {
    mocks.registrarOferta.mockRejectedValueOnce(new Error('banco'));
    await expect(conferir()).resolves.toBeUndefined();

    mocks.reservasAtivasDaPessoa.mockRejectedValueOnce(new Error('agenda'));
    await expect(conferir()).resolves.toBeUndefined();
  });

  it('outra ferramenta ou conversa sem pessoa: nada é lido', async () => {
    await conferir({ ferramenta: { nome: REMARCAR } });
    await conferir({ conversa: { id: randomUUID(), pessoaId: null } });

    expect(mocks.reservasAtivasDaPessoa).not.toHaveBeenCalled();
  });
});
