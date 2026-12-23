/* eslint-disable no-magic-numbers -- limites, códigos HTTP e horários literais nos casos */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { obterApiPublica } from '#core/registry/modules.js';

import {
  buscarReservaComNomes,
  listarPassadasDaPessoa,
  listarProximasDaPessoa,
} from '../adapters/agenda-reservas-da-pessoa.repository.js';
import { apiPublicaDaAgenda } from '../public-api.js';
import {
  agendarPelaEquipe,
  cancelarPelaEquipe,
  formatarReservaDaPessoa,
  listarReservasDaPessoa,
} from './reservas-da-equipe.service.js';

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));

vi.mock('../adapters/agenda-reservas-da-pessoa.repository.js', () => ({
  buscarReservaComNomes: vi.fn(),
  listarPassadasDaPessoa: vi.fn(),
  listarProximasDaPessoa: vi.fn(),
}));

vi.mock('./disponibilidade.service.js', () => ({
  fusoDoTenant: vi.fn().mockResolvedValue('America/Sao_Paulo'),
}));

vi.mock('../public-api.js', () => ({
  apiPublicaDaAgenda: { reservarHorario: vi.fn(), cancelarReserva: vi.fn() },
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const PESSOA = '00000000-0000-0000-0000-0000000000a1';
const AGORA = new Date('2030-01-10T12:00:00Z');
const AUTOR = { usuarioId: 'u-1', papel: 'OPERADOR' };

const linha = (extra = {}) => ({
  id: 'r-1',
  recurso_id: 'rec-1',
  servico_id: 'srv-1',
  pessoa_id: PESSOA,
  inicio: new Date('2030-01-11T15:00:00Z'),
  fim: new Date('2030-01-11T15:30:00Z'),
  ocupado_ate: new Date('2030-01-11T15:30:00Z'),
  estado: 'confirmada',
  expira_em: null,
  origem: 'equipe',
  criado_por_id: 'u-1',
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

const crm = {
  pessoaVisivelParaOPapel: vi.fn(),
  registrarAtividade: vi.fn(),
  oportunidadeAbertaUnicaDaPessoa: vi.fn(),
  oportunidadeVisivelParaOPapel: vi.fn(),
  moverEtapaDaOportunidade: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  obterApiPublica.mockReturnValue(crm);
  crm.pessoaVisivelParaOPapel.mockResolvedValue(true);
  crm.registrarAtividade.mockResolvedValue({});
  listarProximasDaPessoa.mockResolvedValue([]);
  listarPassadasDaPessoa.mockResolvedValue([]);
});

describe('formatarReservaDaPessoa', () => {
  it('traz os nomes e mantém a confirmada como está', () => {
    expect(formatarReservaDaPessoa(linha(), AGORA)).toMatchObject({
      estado: 'confirmada',
      recursoNome: 'Dra. Ana',
      servicoNome: 'Consulta',
      inicio: '2030-01-11T15:00:00.000Z',
    });
  });

  it('pendente vencida aparece como cancelada por expiração', () => {
    const vencida = linha({
      estado: 'pendente_confirmacao',
      expira_em: new Date('2030-01-10T11:00:00Z'),
    });

    expect(formatarReservaDaPessoa(vencida, AGORA)).toMatchObject({
      estado: 'cancelada',
      motivoCancelamento: 'expirada',
      expiraEm: null,
    });
  });

  it('pendente ainda dentro do prazo segue pendente', () => {
    const viva = linha({
      estado: 'pendente_confirmacao',
      expira_em: new Date('2030-01-10T13:00:00Z'),
    });

    expect(formatarReservaDaPessoa(viva, AGORA).estado).toBe('pendente_confirmacao');
  });
});

describe('listarReservasDaPessoa', () => {
  it('pessoa oculta ou inexistente: 404 e nada é lido da agenda', async () => {
    crm.pessoaVisivelParaOPapel.mockResolvedValue(false);

    await expect(
      listarReservasDaPessoa(TENANT, PESSOA, { papel: 'OPERADOR' }, { agora: AGORA }),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(listarProximasDaPessoa).not.toHaveBeenCalled();
    expect(crm.pessoaVisivelParaOPapel).toHaveBeenCalledWith(TENANT, PESSOA, 'OPERADOR');
  });

  it('devolve próximas, passadas e o fuso, com o limite pedido', async () => {
    listarProximasDaPessoa.mockResolvedValue([linha()]);

    const dados = await listarReservasDaPessoa(
      TENANT,
      PESSOA,
      { papel: 'DONO', limite: 3 },
      { agora: AGORA },
    );

    expect(dados.fuso).toBe('America/Sao_Paulo');
    expect(dados.proximas).toHaveLength(1);
    expect(dados.passadas).toEqual([]);

    expect(listarProximasDaPessoa).toHaveBeenCalledWith(TENANT, PESSOA, {
      agora: AGORA,
      limite: 3,
    });
  });
});

describe('agendarPelaEquipe', () => {
  const pedido = { pessoaId: PESSOA, recursoId: 'rec-1', servicoId: 'srv-1', inicio: AGORA };

  it('reserva confirmada, origem equipe e o autor; a atividade falhar não desfaz', async () => {
    apiPublicaDaAgenda.reservarHorario.mockResolvedValue({
      reserva: { id: 'r-1', inicio: AGORA.toISOString() },
      criada: true,
    });

    buscarReservaComNomes.mockResolvedValue(linha());
    crm.registrarAtividade.mockRejectedValue(new Error('flag desligada'));

    const resultado = await agendarPelaEquipe(TENANT, pedido, AUTOR, { agora: AGORA });

    expect(resultado).toMatchObject({ criada: true, atividadeRegistrada: false });

    expect(crm.registrarAtividade).toHaveBeenCalledWith(
      expect.anything(),
      PESSOA,
      expect.objectContaining({ tipoKey: 'reuniao', origem: 'agenda' }),
    );

    expect(apiPublicaDaAgenda.reservarHorario).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        origem: 'equipe',
        estado: 'confirmada',
        criadoPorId: 'u-1',
        chaveDeIdempotencia: expect.stringMatching(/^equipe:/),
      }),
      { agora: AGORA },
    );
  });

  it.each([
    ['um negócio em aberto', () => Promise.resolve('n-1'), 'n-1'],
    ['nenhum ou vários', () => Promise.resolve(null), null],
    ['CRM fora do ar', () => Promise.reject(new Error('x')), null],
  ])('S3-A02 com %s: vínculo sem mover o negócio', async (_, resposta, esperado) => {
    crm.oportunidadeAbertaUnicaDaPessoa.mockImplementation(resposta);

    apiPublicaDaAgenda.reservarHorario.mockResolvedValue({
      reserva: { id: 'r-1', inicio: AGORA.toISOString() },
      criada: true,
    });

    buscarReservaComNomes.mockResolvedValue(linha());

    await agendarPelaEquipe(TENANT, pedido, AUTOR, { agora: AGORA });

    expect(apiPublicaDaAgenda.reservarHorario).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ oportunidadeId: esperado }),
      { agora: AGORA },
    );

    expect(crm.moverEtapaDaOportunidade).not.toHaveBeenCalled();
  });

  it('S3-A02: o negócio escolhido que não é da pessoa (ou está oculto) é 404, sem reservar', async () => {
    crm.oportunidadeVisivelParaOPapel.mockResolvedValue(false);

    await expect(
      agendarPelaEquipe(TENANT, { ...pedido, oportunidadeId: 'n-2' }, AUTOR),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(crm.oportunidadeVisivelParaOPapel).toHaveBeenCalledWith(
      TENANT,
      'n-2',
      'OPERADOR',
      PESSOA,
    );

    expect(apiPublicaDaAgenda.reservarHorario).not.toHaveBeenCalled();
  });

  it('pessoa oculta: 404 antes de reservar', async () => {
    crm.pessoaVisivelParaOPapel.mockResolvedValue(false);

    await expect(agendarPelaEquipe(TENANT, pedido, AUTOR)).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(apiPublicaDaAgenda.reservarHorario).not.toHaveBeenCalled();
  });

  it('repetição pela chave não registra atividade de novo', async () => {
    apiPublicaDaAgenda.reservarHorario.mockResolvedValue({
      reserva: { id: 'r-1', inicio: AGORA.toISOString() },
      criada: false,
    });

    buscarReservaComNomes.mockResolvedValue(linha());

    const resultado = await agendarPelaEquipe(
      TENANT,
      { ...pedido, chaveDeIdempotencia: 'k' },
      AUTOR,
    );

    expect(resultado).toMatchObject({ criada: false, atividadeRegistrada: false });
    expect(crm.registrarAtividade).not.toHaveBeenCalled();
  });
});

describe('cancelarPelaEquipe', () => {
  it('reserva sem pessoa (do bot) a equipe cancela, sem conferir visibilidade nem atividade', async () => {
    buscarReservaComNomes.mockResolvedValue(linha({ pessoa_id: null }));
    apiPublicaDaAgenda.cancelarReserva.mockResolvedValue({ reserva: { id: 'r-1' }, mudou: true });

    const resultado = await cancelarPelaEquipe(TENANT, 'r-1', AUTOR);

    expect(resultado).toMatchObject({ mudou: true, atividadeRegistrada: false });
    expect(crm.pessoaVisivelParaOPapel).not.toHaveBeenCalled();

    expect(apiPublicaDaAgenda.cancelarReserva).toHaveBeenCalledWith(
      TENANT,
      { reservaId: 'r-1', motivo: 'equipe', canceladaPorId: 'u-1' },
      {},
    );
  });

  it('reserva de pessoa oculta: 404 sem cancelar; inexistente: 404', async () => {
    buscarReservaComNomes.mockResolvedValue(linha());
    crm.pessoaVisivelParaOPapel.mockResolvedValue(false);

    await expect(cancelarPelaEquipe(TENANT, 'r-1', AUTOR)).rejects.toMatchObject({
      statusCode: 404,
    });

    buscarReservaComNomes.mockResolvedValue(undefined);

    await expect(cancelarPelaEquipe(TENANT, 'r-9', AUTOR)).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(apiPublicaDaAgenda.cancelarReserva).not.toHaveBeenCalled();
  });
});
