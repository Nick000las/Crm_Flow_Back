/* eslint-disable no-magic-numbers -- durações e minutos literais nos casos */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { listarBloqueiosAplicaveis } from '../adapters/agenda-bloqueios.repository.js';
import { listarExpediente } from '../adapters/agenda-expediente.repository.js';
import { buscarRecurso } from '../adapters/agenda-recursos.repository.js';
import {
  buscarServico,
  listarRecursosDosServicos,
} from '../adapters/agenda-servicos.repository.js';
import { buscarFusoDoTenant } from '../adapters/agenda-tenant.repository.js';
import { carregarDadosDeHorarios } from './horarios-dados.js';
import { obterRegraEfetiva } from './regras.service.js';

vi.mock('../adapters/agenda-bloqueios.repository.js', () => ({
  listarBloqueiosAplicaveis: vi.fn(),
}));

vi.mock('../adapters/agenda-expediente.repository.js', () => ({ listarExpediente: vi.fn() }));
vi.mock('../adapters/agenda-recursos.repository.js', () => ({ buscarRecurso: vi.fn() }));

vi.mock('../adapters/agenda-servicos.repository.js', () => ({
  buscarServico: vi.fn(),
  listarRecursosDosServicos: vi.fn(),
}));

vi.mock('../adapters/agenda-tenant.repository.js', () => ({ buscarFusoDoTenant: vi.fn() }));
vi.mock('./regras.service.js', () => ({ obterRegraEfetiva: vi.fn() }));

const pedido = {
  recursoId: 'rec',
  servicoId: 'ser',
  de: new Date('2030-01-10T00:00:00Z'),
  ate: new Date('2030-01-11T00:00:00Z'),
};

beforeEach(() => {
  vi.clearAllMocks();
  buscarRecurso.mockResolvedValue({ ativo: true, unidade_id: 'uni' });
  buscarServico.mockResolvedValue({ ativo: true, duracao_minutos: 30, intervalo_minutos: 5 });
  listarRecursosDosServicos.mockResolvedValue([{ recurso_id: 'rec' }]);
  buscarFusoDoTenant.mockResolvedValue('America/Sao_Paulo');
  listarExpediente.mockResolvedValue([{ dia_semana: 4, inicio_minutos: 480, fim_minutos: 720 }]);
  listarBloqueiosAplicaveis.mockResolvedValue([]);

  obterRegraEfetiva.mockResolvedValue({
    antecedenciaMinimaMinutos: 60,
    antecedenciaMaximaDias: 30,
    limitePorDia: null,
  });
});

describe('dados do cálculo de horários', () => {
  it('monta os dados e inclui os bloqueios da unidade', async () => {
    const dados = await carregarDadosDeHorarios('t', pedido);

    expect(dados.servico).toEqual({ duracaoMinutos: 30, intervaloMinutos: 5 });
    expect(dados.expediente).toEqual([{ diaSemana: 4, inicioMinutos: 480, fimMinutos: 720 }]);

    expect(listarBloqueiosAplicaveis).toHaveBeenCalledWith('t', ['rec', 'uni'], {
      de: pedido.de,
      ate: pedido.ate,
    });
  });

  it.each([
    ['fim antes do início', () => {}, { ate: new Date('2030-01-09T00:00:00Z') }, 400],
    ['janela grande demais', () => {}, { ate: new Date('2032-01-10T00:00:00Z') }, 400],
    ['recurso inexistente', () => buscarRecurso.mockResolvedValue(null), {}, 404],
    ['recurso inativo', () => buscarRecurso.mockResolvedValue({ ativo: false }), {}, 400],
    ['serviço inexistente', () => buscarServico.mockResolvedValue(null), {}, 404],
    ['serviço inativo', () => buscarServico.mockResolvedValue({ ativo: false }), {}, 400],
    ['recurso não atende', () => listarRecursosDosServicos.mockResolvedValue([]), {}, 400],
    ['empresa sem fuso', () => buscarFusoDoTenant.mockResolvedValue(null), {}, 400],
  ])('%s', async (_caso, preparar, mudanca, statusCode) => {
    preparar();

    await expect(carregarDadosDeHorarios('t', { ...pedido, ...mudanca })).rejects.toMatchObject({
      statusCode,
    });

    expect(listarExpediente).not.toHaveBeenCalled();
  });
});
