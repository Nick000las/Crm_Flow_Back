/* eslint-disable no-magic-numbers -- datas e contagens literais nos casos */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { obterApiPublica } from '#core/registry/modules.js';

import {
  listarBloqueiosDoPeriodo,
  listarExpedienteDosRecursos,
  listarRecursosDoQuadro,
  listarReservasDoPeriodo as listarNoBanco,
} from '../adapters/agenda-quadro.repository.js';
import { diasDoQuadro, listarReservasDoPeriodo, montarQuadro } from './quadro.service.js';

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));

vi.mock('../adapters/agenda-quadro.repository.js', () => ({
  listarBloqueiosDoPeriodo: vi.fn(),
  listarExpedienteDosRecursos: vi.fn(),
  listarRecursosDoQuadro: vi.fn(),
  listarReservasDoPeriodo: vi.fn(),
}));

vi.mock('./disponibilidade.service.js', async (importar) => ({
  ...(await importar()),
  fusoDoTenant: vi.fn().mockResolvedValue('America/Sao_Paulo'),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const AUTOR = { usuarioId: 'u-1', papel: 'OPERADOR' };
const AGORA = new Date('2030-01-10T12:00:00Z');
const PESSOA = '00000000-0000-0000-0000-0000000000a1';

const reserva = (extra = {}) => ({
  id: 'r-1',
  recurso_id: 'rec-1',
  servico_id: 's-1',
  pessoa_id: PESSOA,
  inicio: new Date('2030-01-11T15:00:00Z'),
  fim: new Date('2030-01-11T15:30:00Z'),
  ocupado_ate: new Date('2030-01-11T15:30:00Z'),
  estado: 'confirmada',
  expira_em: null,
  origem: 'equipe',
  criado_por_id: null,
  confirmada_em: null,
  cancelada_em: null,
  cancelada_por_id: null,
  motivo_cancelamento: null,
  created_at: AGORA,
  updated_at: AGORA,
  recurso_nome: 'Dra. Ana',
  servico_nome: 'Consulta',
  ...extra,
});

const buscarPessoas = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  obterApiPublica.mockReturnValue({ buscarPessoasParaVinculo: buscarPessoas });
  buscarPessoas.mockResolvedValue({ itens: [{ pessoaId: PESSOA, nome: 'Maria', email: 'x@y.z' }] });
  listarNoBanco.mockResolvedValue([reserva()]);
  listarRecursosDoQuadro.mockResolvedValue([]);
  listarExpedienteDosRecursos.mockResolvedValue([]);
  listarBloqueiosDoPeriodo.mockResolvedValue([]);
});

describe('diasDoQuadro', () => {
  it('devolve cada dia com início e fim no fuso (São Paulo = UTC-3)', () => {
    const dias = diasDoQuadro('2030-01-11', 2, 'America/Sao_Paulo');

    expect(dias).toEqual([
      {
        data: '2030-01-11',
        diaSemana: 5,
        inicio: '2030-01-11T03:00:00.000Z',
        fim: '2030-01-12T03:00:00.000Z',
      },
      {
        data: '2030-01-12',
        diaSemana: 6,
        inicio: '2030-01-12T03:00:00.000Z',
        fim: '2030-01-13T03:00:00.000Z',
      },
    ]);
  });

  it('vira o mês e o ano', () => {
    const dias = diasDoQuadro('2030-12-31', 2, 'America/Sao_Paulo');

    expect(dias.map((dia) => dia.data)).toEqual(['2030-12-31', '2031-01-01']);
  });
});

describe('listarReservasDoPeriodo', () => {
  it('lê a janela em dia local, traz só o nome da pessoa e marca a pendente vencida como cancelada', async () => {
    listarNoBanco.mockResolvedValue([
      reserva({
        estado: 'pendente_confirmacao',
        expira_em: new Date('2020-01-01T00:00:00Z'),
      }),
    ]);

    const dados = await listarReservasDoPeriodo(
      TENANT,
      { de: '2030-01-11', ate: '2030-01-12' },
      AUTOR,
      { agora: AGORA },
    );

    expect(listarNoBanco).toHaveBeenCalledWith(TENANT, {
      de: new Date('2030-01-11T03:00:00Z'),
      ate: new Date('2030-01-12T03:00:00Z'),
      recursoId: null,
      limite: 2000,
    });

    expect(dados.itens[0]).toMatchObject({
      pessoaNome: 'Maria',
      estado: 'cancelada',
      motivoCancelamento: 'expirada',
    });

    expect(JSON.stringify(dados)).not.toContain('x@y.z');
    expect(dados.truncado).toBe(false);
  });

  it('janela de mais de 31 dias, invertida ou vazia: 400', async () => {
    const pedir = (de, ate) => listarReservasDoPeriodo(TENANT, { de, ate }, AUTOR);

    await expect(pedir('2030-01-01', '2030-03-01')).rejects.toMatchObject({ statusCode: 400 });
    await expect(pedir('2030-01-10', '2030-01-05')).rejects.toMatchObject({ statusCode: 400 });
    await expect(pedir('2030-01-10', '2030-01-10')).rejects.toMatchObject({ statusCode: 400 });
    await expect(pedir('2030-01-01', '2030-02-01')).resolves.toBeTruthy();
  });

  it('sem CRM ou com erro nele, segue sem nomes', async () => {
    buscarPessoas.mockRejectedValue(new Error('módulo não contratado'));

    const dados = await listarReservasDoPeriodo(
      TENANT,
      { de: '2030-01-11', ate: '2030-01-12' },
      AUTOR,
    );

    expect(dados.itens[0].pessoaNome).toBeNull();
  });

  it('corta em 2000 e avisa com truncado', async () => {
    listarNoBanco.mockResolvedValue(
      Array.from({ length: 2001 }, () => reserva({ pessoa_id: null })),
    );

    const dados = await listarReservasDoPeriodo(
      TENANT,
      { de: '2030-01-11', ate: '2030-01-12' },
      AUTOR,
    );

    expect(dados.itens).toHaveLength(2000);
    expect(dados.truncado).toBe(true);
  });
});

describe('montarQuadro', () => {
  it('separa os bloqueios por escopo e o expediente por recurso', async () => {
    const base = { tipo: 'profissional', descricao: null, usuario_id: null, ativo: true };
    const datas = { created_at: AGORA, updated_at: AGORA };

    listarRecursosDoQuadro.mockResolvedValue([
      { ...base, ...datas, id: 'rec-1', nome: 'Ana', unidade_id: 'uni-1' },
      { ...base, ...datas, id: 'rec-2', nome: 'Beto', unidade_id: null },
    ]);

    listarExpedienteDosRecursos.mockResolvedValue([
      { recurso_id: 'rec-1', dia_semana: 1, inicio_minutos: 480, fim_minutos: 1080 },
    ]);

    const bloco = (id, recurso_id) => ({
      id,
      recurso_id,
      tipo: 'pontual',
      motivo: null,
      inicio: new Date('2030-01-11T15:00:00Z'),
      fim: new Date('2030-01-11T16:00:00Z'),
    });

    listarBloqueiosDoPeriodo.mockResolvedValue([
      bloco('b-1', null),
      bloco('b-2', 'uni-1'),
      bloco('b-3', 'rec-2'),
    ]);

    const dados = await montarQuadro(TENANT, { data: '2030-01-11', dias: 1 }, AUTOR, {
      agora: AGORA,
    });

    expect(dados.recursos[0].expediente).toEqual([{ diaSemana: 1, inicio: '08:00', fim: '18:00' }]);
    expect(dados.recursos[0].bloqueios.map((b) => b.escopo)).toEqual(['empresa', 'unidade']);

    expect(dados.recursos[1].bloqueios.map((b) => [b.id, b.escopo])).toEqual([
      ['b-1', 'empresa'],
      ['b-3', 'recurso'],
    ]);

    expect(listarBloqueiosDoPeriodo).toHaveBeenCalledWith(
      TENANT,
      expect.arrayContaining(['rec-1', 'rec-2', 'uni-1']),
      expect.any(Object),
    );
  });

  it('recurso pedido que não existe: 404', async () => {
    await expect(
      montarQuadro(TENANT, { data: '2030-01-11', dias: 1, recursoId: 'x' }, AUTOR),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});
