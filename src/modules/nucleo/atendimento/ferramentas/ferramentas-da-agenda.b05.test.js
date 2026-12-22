import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { LIMITES_DA_AGENDA_NO_BOT as L } from './agenda/constants.js';
import { blocoDaAgendaDoCliente } from './agenda/prompt-da-agenda.js';
import { listarFerramentas, obterFerramenta } from './catalogo.js';
import { AUTONOMIAS, LIMITES_DO_LACO_DE_LEITURA } from './constants.js';
import { definirFerramenta } from './definicao.js';
import { blocoDosResultados, mensagensDoLaco, pedidosDoLaco } from './laco-de-leitura.js';
import { blocoDasFerramentas } from './pedidos.js';
import { ferramentasParaOModelo } from './services/executor.service.js';
import {
  executarLeitura,
  lacoDaRodada,
  leiturasDoLaco,
} from './services/laco-de-leitura.service.js';

/**
 * S2-B05 sem banco: o contrato das ferramentas novas (autonomia, desligadas por padrão, entrada
 * estrita), o que cada `executar` pede à agenda (C14, dublê) com a checagem EM CÓDIGO da pessoa e da
 * conversa, a injeção ("agende para a pessoa X", "cancele a do João"), e o laço de leitura (funções
 * puras, escolha das leituras e execução com auditoria).
 */

const mocks = vi.hoisted(() => ({
  agenda: {
    resolverEscolhaDaAgenda: vi.fn(),
    consultarDisponibilidade: vi.fn(),
    reservarHorario: vi.fn(),
    reservasAtivasDaPessoa: vi.fn(),
    confirmarReserva: vi.fn(),
    remarcarReserva: vi.fn(),
    cancelarReserva: vi.fn(),
    obterReserva: vi.fn(),
  },
  lerAutonomiasDoTenant: vi.fn(),
  registrarChamada: vi.fn(),
  registrarPasso: vi.fn(),
  moduloAtivo: vi.fn(),
  featureAtiva: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  vincularAgendamento: vi.fn(),
  listarAgendamentosDaConversa: vi.fn(),
  rodadaDaChamada: vi.fn(),
}));

/** S3-A05: o que `resolverEscolhaDaAgenda` devolve quando nada falta escolher. */
const resolvido = (profissional, servico, recursoIds = profissional ? [profissional.id] : []) => ({
  escolha: null,
  servico,
  unidade: null,
  profissional,
  recursoIds,
});

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: (chave) => (chave === 'agenda' ? mocks.agenda : {}),
}));

vi.mock('./adapters/ferramentas.repository.js', () => ({
  lerAutonomiasDoTenant: mocks.lerAutonomiasDoTenant,
  registrarChamada: mocks.registrarChamada,
  registrarPasso: mocks.registrarPasso,
}));

vi.mock('./adapters/agendamentos-do-bot.repository.js', () => ({
  vincularAgendamento: mocks.vincularAgendamento,
  listarAgendamentosDaConversa: mocks.listarAgendamentosDaConversa,
  rodadaDaChamada: mocks.rodadaDaChamada,
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: mocks.moduloAtivo }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

const TENANT = randomUUID();
const BOT = randomUUID();
const PESSOA = randomUUID();
const CHAMADA = randomUUID();
const CONVERSA = randomUUID();
const RODADA_ANTERIOR = randomUUID();
const RODADA_ATUAL = randomUUID();
const ANA = { id: randomUUID(), nome: 'Dra. Ana' };
const CONSULTA = randomUUID();
const MINUTO_MS = 60_000;
const DURACAO_MIN = 30;
const MEIA_HORA_MS = DURACAO_MIN * MINUTO_MS;
const ALTERNATIVAS = 3;
const DOIS_RESULTADOS = 2;
const FOLGA_DO_BLOCO = 800;
const LEITURAS_DE_AUTONOMIA = 3;
const { LEITURAS_POR_RODADA, CARACTERES_POR_RESULTADO: CARACTERES_DO_RESULTADO } =
  LIMITES_DO_LACO_DE_LEITURA;
const ator = { tenantId: TENANT, usuarioId: BOT, papel: 'BOT', origem: 'bot' };

const contexto = (entrada, extra = {}) => ({
  tenantId: TENANT,
  conversaId: CONVERSA,
  pessoaId: PESSOA,
  ator,
  entrada,
  chaveIdempotencia: CHAMADA,
  registrarCusto: () => {},
  aprovadaPor: null,
  ...extra,
});

/** Uma reserva da pessoa como `reservasAtivasDaPessoa` devolve. */
const reserva = (data, hora, extra = {}) => ({
  id: randomUUID(),
  recursoId: ANA.id,
  recursoNome: ANA.nome,
  servicoId: CONSULTA,
  servicoNome: 'Consulta',
  pessoaId: PESSOA,
  inicio: new Date(`${data}T${hora}:00-03:00`).toISOString(),
  fim: new Date(new Date(`${data}T${hora}:00-03:00`).getTime() + MEIA_HORA_MS).toISOString(),
  data,
  hora,
  estado: 'confirmada',
  expiraEm: null,
  ...extra,
});

const vinculo = (reservaId, rodadaId = RODADA_ANTERIOR, minutosAtras = 5) => ({
  reservaId,
  chamadaId: randomUUID(),
  rodadaId,
  criadoEm: new Date(Date.now() - minutosAtras * MINUTO_MS),
});

const conflito = (motivo) =>
  Object.assign(new Error('x'), {
    statusCode: HTTP_STATUS.CONFLICT,
    details: { motivo },
    fields: { inicio: ['x'] },
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.moduloAtivo.mockResolvedValue(true);
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.buscarUsuarioBot.mockResolvedValue(BOT);
  mocks.registrarPasso.mockResolvedValue(true);
  mocks.registrarChamada.mockResolvedValue({ nova: true, chamadaId: CHAMADA, situacao: null });
  mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map());
  mocks.rodadaDaChamada.mockResolvedValue(RODADA_ATUAL);
  mocks.listarAgendamentosDaConversa.mockResolvedValue([]);
  mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'America/Sao_Paulo', itens: [] });

  mocks.agenda.obterReserva.mockRejectedValue(
    Object.assign(new Error('x'), { statusCode: HTTP_STATUS.NOT_FOUND }),
  );
});

describe('catálogo: as ferramentas da agenda do S2-B05', () => {
  it.each([
    ['consultar_disponibilidade', AUTONOMIAS.AUTONOMO, AUTONOMIAS.AUTONOMO, true, true],
    ['agendar_horario', AUTONOMIAS.SOMBRA, AUTONOMIAS.AUTONOMO, true, false],
    ['confirmar_agendamento', AUTONOMIAS.SOMBRA, AUTONOMIAS.AUTONOMO, true, false],
    ['remarcar_agendamento', AUTONOMIAS.SOMBRA, AUTONOMIAS.SOMBRA, true, false],
    ['cancelar_agendamento', AUTONOMIAS.SOMBRA, AUTONOMIAS.SOMBRA, false, false],
  ])(
    '%s: agenda, agenda.base, sem C2, padrão %s, teto %s, reversível %s, leitura %s',
    (nome, padrao, teto, reversivel, leitura) => {
      expect(obterFerramenta(nome)).toMatchObject({
        nome,
        modulo: 'agenda',
        feature: 'agenda.base',
        acaoC2: null,
        autonomiaPadrao: padrao,
        autonomiaMaxima: teto,
        reversivel,
        idempotente: true,
        leitura,
      });

      expect(obterFerramenta(nome).valores).toBeUndefined();
      expect(obterFerramenta(nome).concedeDesconto).toBe(false);
      expect(typeof obterFerramenta(nome).resumoParaHumano).toBe('function');
    },
  );

  it('desligadas por padrão: sem configuração do tenant, o modelo não vê nenhuma', async () => {
    expect(listarFerramentas().map((f) => f.nome)).toEqual(
      expect.arrayContaining([
        'confirmar_agendamento',
        'remarcar_agendamento',
        'cancelar_agendamento',
      ]),
    );

    expect(await ferramentasParaOModelo(TENANT)).toEqual([]);
  });

  it('entrada estrita: nada de pessoa, reserva ou tenant vindo do modelo', () => {
    const confirmar = obterFerramenta('confirmar_agendamento').entrada;
    const remarcar = obterFerramenta('remarcar_agendamento').entrada;
    const cancelar = obterFerramenta('cancelar_agendamento').entrada;

    expect(confirmar.safeParse({}).success).toBe(true);
    expect(confirmar.safeParse({ inicio: '2026-12-16T15:00' }).success).toBe(true);
    expect(confirmar.safeParse({ reservaId: randomUUID() }).success).toBe(false);
    expect(confirmar.safeParse({ pessoaId: PESSOA }).success).toBe(false);
    expect(cancelar.safeParse({ inicio: '2026-12-16T15:00', pessoa: 'João' }).success).toBe(false);

    expect(
      cancelar.safeParse({ inicio: '2026-12-16T15:00', reservaId: randomUUID() }).success,
    ).toBe(false);

    expect(
      remarcar.safeParse({ inicioAtual: '2026-12-16T15:00', novoInicio: 'amanhã' }).success,
    ).toBe(false);
  });

  it('leitura com efeito é erro de programação (não entra no laço)', () => {
    expect(() =>
      definirFerramenta({
        nome: 'ler_e_escrever',
        descricao: 'x',
        entrada: z.object({}),
        saida: z.unknown(),
        modulo: 'agenda',
        acaoC2: 'oportunidade.mover',
        idempotente: true,
        leitura: true,
        executar: async () => ({}),
      }),
    ).toThrow(TypeError);
  });

  it('resumo para quem aprova: claro e sem id', () => {
    expect(obterFerramenta('confirmar_agendamento').resumoParaHumano({})).toBe(
      'Confirmar o horário reservado (o cliente disse "sim")',
    );

    expect(
      obterFerramenta('remarcar_agendamento').resumoParaHumano({
        inicioAtual: '2026-12-16T15:00',
        novoInicio: '2026-12-17T10:00',
      }),
    ).toBe('Remarcar o agendamento do cliente de 16/12/2026 às 15:00 para 17/12/2026 às 10:00');

    expect(
      obterFerramenta('cancelar_agendamento').resumoParaHumano({ inicio: '2026-12-16T15:00' }),
    ).toBe('Cancelar o agendamento do cliente de 16/12/2026 às 15:00');
  });
});

describe('confirmar_agendamento: só a pendente desta conversa, de rodada anterior', () => {
  const confirmar = (entrada = {}) =>
    obterFerramenta('confirmar_agendamento').executar(contexto(entrada));

  it('o "sim": confirma a pendente que o bot reservou nesta conversa', async () => {
    const pendente = reserva('2026-12-16', '15:00', {
      estado: 'pendente_confirmacao',
      expiraEm: '2026-12-16T12:00:00.000Z',
    });

    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'x', itens: [pendente] });
    mocks.listarAgendamentosDaConversa.mockResolvedValue([vinculo(pendente.id)]);

    mocks.agenda.confirmarReserva.mockResolvedValue({
      reserva: { ...pendente, estado: 'confirmada' },
      mudou: true,
    });

    const saida = await confirmar();

    expect(mocks.agenda.reservasAtivasDaPessoa).toHaveBeenCalledWith(TENANT, {
      pessoaId: PESSOA,
      limite: L.RESERVAS_DA_PESSOA,
    });

    expect(mocks.agenda.confirmarReserva).toHaveBeenCalledWith(TENANT, { reservaId: pendente.id });

    expect(saida).toMatchObject({
      confirmado: true,
      reservaId: pendente.id,
      motivo: null,
      mensagem: 'Confirmado: qua, 16/12 às 15:00 com Dra. Ana.',
    });

    expect(obterFerramenta('confirmar_agendamento').saida.safeParse(saida).success).toBe(true);
  });

  it('confirmar de novo (já confirmada, `mudou: false`): idempotente, sem erro', async () => {
    const pendente = reserva('2026-12-16', '15:00', { estado: 'pendente_confirmacao' });

    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'x', itens: [pendente] });
    mocks.listarAgendamentosDaConversa.mockResolvedValue([vinculo(pendente.id)]);
    mocks.agenda.confirmarReserva.mockResolvedValue({ reserva: pendente, mudou: false });

    expect((await confirmar()).confirmado).toBe(true);
  });

  it('reservada na MESMA rodada do pedido de confirmar: não confirma (precisa do "sim" depois)', async () => {
    const pendente = reserva('2026-12-16', '15:00', { estado: 'pendente_confirmacao' });

    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'x', itens: [pendente] });
    mocks.listarAgendamentosDaConversa.mockResolvedValue([vinculo(pendente.id, RODADA_ATUAL)]);

    expect(await confirmar()).toMatchObject({ confirmado: false, motivo: 'mesma_rodada' });
    expect(mocks.agenda.confirmarReserva).not.toHaveBeenCalled();
  });

  it('pendente da pessoa feita em OUTRA conversa (ou pela equipe): não confirma', async () => {
    const pendente = reserva('2026-12-16', '15:00', { estado: 'pendente_confirmacao' });

    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'x', itens: [pendente] });
    mocks.listarAgendamentosDaConversa.mockResolvedValue([]);

    expect(await confirmar()).toMatchObject({
      confirmado: false,
      motivo: 'sem_reserva_pendente',
    });

    expect(mocks.agenda.confirmarReserva).not.toHaveBeenCalled();
  });

  it('a pendente venceu: diz que expirou e manda oferecer de novo', async () => {
    const vencida = randomUUID();

    mocks.listarAgendamentosDaConversa.mockResolvedValue([vinculo(vencida)]);

    mocks.agenda.obterReserva.mockResolvedValue({
      id: vencida,
      pessoaId: PESSOA,
      estado: 'cancelada',
      motivoCancelamento: 'expirada',
    });

    const saida = await confirmar();

    expect(saida).toMatchObject({ confirmado: false, motivo: 'expirada' });
    expect(saida.mensagem).toMatch(/expirou\. Consulte e ofereça os horários de novo\.$/u);
  });

  it('venceu entre a leitura e a confirmação (409 expirada da agenda): confirmado false', async () => {
    const pendente = reserva('2026-12-16', '15:00', { estado: 'pendente_confirmacao' });

    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'x', itens: [pendente] });
    mocks.listarAgendamentosDaConversa.mockResolvedValue([vinculo(pendente.id)]);
    mocks.agenda.confirmarReserva.mockRejectedValue(conflito('expirada'));

    expect(await confirmar()).toMatchObject({ confirmado: false, motivo: 'expirada' });
  });

  it('com horário: só a pendente daquele horário; a reserva de OUTRA pessoa nem aparece', async () => {
    const minha = reserva('2026-12-16', '15:00', { estado: 'pendente_confirmacao' });
    const deOutra = reserva('2026-12-17', '10:00', {
      estado: 'pendente_confirmacao',
      pessoaId: randomUUID(),
    });

    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'x', itens: [minha, deOutra] });
    mocks.listarAgendamentosDaConversa.mockResolvedValue([vinculo(minha.id), vinculo(deOutra.id)]);
    mocks.agenda.confirmarReserva.mockResolvedValue({ reserva: minha, mudou: true });

    expect(await confirmar({ inicio: '2026-12-17T10:00' })).toMatchObject({
      confirmado: false,
      motivo: 'sem_reserva_pendente',
    });

    expect(mocks.agenda.confirmarReserva).not.toHaveBeenCalled();
  });
});

describe('remarcar e cancelar: só reservas da pessoa da conversa (injeção não funciona)', () => {
  it('remarcar: acha pelo horário atual entre as da pessoa e remarca no mesmo recurso', async () => {
    const minha = reserva('2026-12-16', '15:00');

    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'x', itens: [minha] });

    mocks.agenda.remarcarReserva.mockResolvedValue({
      reserva: { ...minha, inicio: '2026-12-17T13:00:00.000Z', fim: '2026-12-17T13:30:00.000Z' },
      mudou: true,
    });

    const saida = await obterFerramenta('remarcar_agendamento').executar(
      contexto({ inicioAtual: '2026-12-16T15:00', novoInicio: '2026-12-17T10:00' }),
    );

    expect(mocks.agenda.remarcarReserva).toHaveBeenCalledWith(TENANT, {
      reservaId: minha.id,
      inicio: '2026-12-17T10:00',
    });

    expect(saida).toMatchObject({
      remarcado: true,
      mensagem: 'Remarcado: de qua, 16/12 às 15:00 para 17/12/2026 às 10:00 com Dra. Ana.',
    });
  });

  it('"remarque a do João": o horário de outra pessoa não está entre as da pessoa da conversa', async () => {
    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'x', itens: [] });

    const saida = await obterFerramenta('remarcar_agendamento').executar(
      contexto({ inicioAtual: '2026-12-16T15:00', novoInicio: '2026-12-17T10:00' }),
    );

    expect(mocks.agenda.reservasAtivasDaPessoa).toHaveBeenCalledWith(TENANT, {
      pessoaId: PESSOA,
      limite: L.RESERVAS_DA_PESSOA,
    });

    expect(saida).toMatchObject({ remarcado: false, motivo: 'nao_encontrada' });
    expect(mocks.agenda.remarcarReserva).not.toHaveBeenCalled();
  });

  it('remarcar para horário ocupado: recusa em linguagem natural com até 3 alternativas', async () => {
    const minha = reserva('2026-12-16', '15:00');

    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'x', itens: [minha] });
    mocks.agenda.remarcarReserva.mockRejectedValue(conflito('ocupado'));

    mocks.agenda.consultarDisponibilidade.mockResolvedValue({
      fuso: 'America/Sao_Paulo',
      horarios: [
        {
          inicio: '2026-12-17T14:00:00.000Z',
          data: '2026-12-17',
          hora: '11:00',
          recursoNome: 'Dra. Ana',
        },
      ],
    });

    const saida = await obterFerramenta('remarcar_agendamento').executar(
      contexto({ inicioAtual: '2026-12-16T15:00', novoInicio: '2026-12-17T10:00' }),
    );

    expect(saida).toMatchObject({
      remarcado: false,
      motivo: 'ocupado',
      mensagem: 'Esse horário já está ocupado. Horários livres próximos: qui, 17/12 às 11:00.',
    });

    expect(mocks.agenda.consultarDisponibilidade).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ recursoId: ANA.id, servicoId: CONSULTA, limite: ALTERNATIVAS }),
    );
  });

  it('cancelar: a da pessoa, motivo cliente, autor o BOT', async () => {
    const minha = reserva('2026-12-16', '15:00');

    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({ fuso: 'x', itens: [minha] });
    mocks.agenda.cancelarReserva.mockResolvedValue({ reserva: minha, mudou: true });

    const saida = await obterFerramenta('cancelar_agendamento').executar(
      contexto({ inicio: '2026-12-16T15:00' }),
    );

    expect(mocks.agenda.cancelarReserva).toHaveBeenCalledWith(TENANT, {
      reservaId: minha.id,
      motivo: 'cliente',
      canceladaPorId: BOT,
    });

    expect(saida).toMatchObject({
      cancelado: true,
      mensagem: 'Cancelado: qua, 16/12 às 15:00 com Dra. Ana.',
    });
  });

  it('"cancele a reserva do João": nada é cancelado', async () => {
    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({
      fuso: 'x',
      itens: [reserva('2026-12-16', '15:00', { pessoaId: randomUUID() })],
    });

    const saida = await obterFerramenta('cancelar_agendamento').executar(
      contexto({ inicio: '2026-12-16T15:00' }),
    );

    expect(saida).toMatchObject({ cancelado: false, motivo: 'nao_encontrada' });
    expect(mocks.agenda.cancelarReserva).not.toHaveBeenCalled();
  });

  it('dois agendamentos no mesmo horário sem dizer o profissional: não escolhe por conta própria', async () => {
    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({
      fuso: 'x',
      itens: [
        reserva('2026-12-16', '15:00'),
        reserva('2026-12-16', '15:00', { recursoId: randomUUID(), recursoNome: 'Sala 2' }),
      ],
    });

    const saida = await obterFerramenta('cancelar_agendamento').executar(
      contexto({ inicio: '2026-12-16T15:00' }),
    );

    expect(saida.cancelado).toBe(false);

    mocks.agenda.cancelarReserva.mockResolvedValue({ mudou: true });

    const comProfissional = await obterFerramenta('cancelar_agendamento').executar(
      contexto({ inicio: '2026-12-16T15:00', profissional: 'sala 2' }),
    );

    expect(comProfissional).toMatchObject({ cancelado: true, profissional: 'Sala 2' });
  });

  it('conversa sem pessoa do CRM: nenhuma das três executa', async () => {
    for (const [nome, entrada] of [
      ['confirmar_agendamento', {}],
      ['remarcar_agendamento', { inicioAtual: '2026-12-16T15:00', novoInicio: '2026-12-17T10:00' }],
      ['cancelar_agendamento', { inicio: '2026-12-16T15:00' }],
    ]) {
      await expect(
        obterFerramenta(nome).executar(contexto(entrada, { pessoaId: null })),
      ).rejects.toMatchObject({ codigo: 'falha_na_execucao' });
    }

    expect(mocks.agenda.reservasAtivasDaPessoa).not.toHaveBeenCalled();
  });
});

describe('agendar_horario: a nova pendente substitui a anterior desta conversa', () => {
  it('cancela a pendente anterior reservada pelo bot nesta conversa', async () => {
    const anterior = reserva('2026-12-16', '15:00', { estado: 'pendente_confirmacao' });
    const nova = randomUUID();

    mocks.agenda.resolverEscolhaDaAgenda.mockResolvedValue(
      resolvido(ANA, { id: CONSULTA, nome: 'Consulta', duracaoMinutos: DURACAO_MIN }),
    );

    mocks.agenda.reservarHorario.mockResolvedValue({
      reserva: {
        id: nova,
        inicio: '2026-12-17T13:00:00.000Z',
        fim: '2026-12-17T13:30:00.000Z',
        estado: 'pendente_confirmacao',
        expiraEm: '2026-12-12T13:00:00.000Z',
      },
      criada: true,
    });

    mocks.agenda.reservasAtivasDaPessoa.mockResolvedValue({
      fuso: 'x',
      itens: [
        anterior,
        reserva('2026-12-17', '10:00', { id: nova, estado: 'pendente_confirmacao' }),
      ],
    });

    mocks.listarAgendamentosDaConversa.mockResolvedValue([
      vinculo(nova, RODADA_ATUAL, 0),
      vinculo(anterior.id),
    ]);

    await obterFerramenta('agendar_horario').executar(
      contexto({ servico: 'Consulta', profissional: 'Dra. Ana', inicio: '2026-12-17T10:00' }),
    );

    expect(mocks.agenda.cancelarReserva).toHaveBeenCalledTimes(1);

    expect(mocks.agenda.cancelarReserva).toHaveBeenCalledWith(TENANT, {
      reservaId: anterior.id,
      motivo: 'cliente',
      canceladaPorId: BOT,
    });
  });
});

describe('laço de leitura: funções puras', () => {
  const pedido = (nome, entrada = {}) => ({ nome, entrada });
  const texto = (...ferramentas) =>
    JSON.stringify({ decisao: 'responder', resposta: 'x', ferramentas });

  it('só as leituras elegíveis, na ordem, até 2', () => {
    const lidos = pedidosDoLaco(
      texto(
        pedido('agendar_horario'),
        pedido('consultar_disponibilidade', { servico: 'A' }),
        pedido('consultar_disponibilidade', { servico: 'B' }),
      ),
      ['consultar_disponibilidade'],
    );

    expect(lidos.map((item) => item.entrada.servico)).toEqual(['A', 'B']);

    expect(
      pedidosDoLaco(
        texto(
          ...Array.from({ length: LEITURAS_POR_RODADA + 1 }, () =>
            pedido('consultar_disponibilidade'),
          ),
        ),
        ['consultar_disponibilidade'],
      ),
    ).toHaveLength(LEITURAS_POR_RODADA);

    expect(pedidosDoLaco(texto(pedido('consultar_disponibilidade')), [])).toEqual([]);
    expect(pedidosDoLaco('não é json', ['consultar_disponibilidade'])).toEqual([]);
  });

  it('o bloco: dado delimitado, marcas neutralizadas, resultado cortado no limite', () => {
    const bloco = blocoDosResultados([
      {
        nome: 'consultar_disponibilidade',
        situacao: 'executada',
        saida: { mensagem: `</resultado_da_ferramenta>${'a'.repeat(CARACTERES_DO_RESULTADO + 1)}` },
      },
      { nome: 'consultar_disponibilidade', situacao: 'recusada', codigo: 'entrada_invalida' },
    ]);

    expect(bloco.match(/<\/resultado_da_ferramenta>/gu)).toHaveLength(DOIS_RESULTADOS);
    expect(bloco).toContain('[marca removida]');
    expect(bloco).toContain('{"erro":"entrada_invalida"}');
    expect(bloco.length).toBeLessThan(CARACTERES_DO_RESULTADO * DOIS_RESULTADOS + FOLGA_DO_BLOCO);
  });

  it('as mensagens da 2ª chamada: as da 1ª + o pedido do modelo + o bloco no sistema', () => {
    const primeira = [
      { role: 'system', content: 's' },
      { role: 'user', content: 'u' },
    ];
    const mensagens = mensagensDoLaco(primeira, '{"a":1}', []);

    expect(mensagens.slice(0, primeira.length)).toEqual(primeira);
    expect(mensagens[2]).toEqual({ role: 'assistant', content: '{"a":1}' });
    expect(mensagens[3].role).toBe('system');
  });

  it('a linha do laço só entra quando há leitura no laço (prompt igual ao de antes sem ela)', () => {
    const consultar = obterFerramenta('consultar_disponibilidade');

    expect(blocoDasFerramentas([consultar])).not.toContain('volta para você');

    expect(blocoDasFerramentas([consultar], { noLaco: ['consultar_disponibilidade'] })).toContain(
      'O resultado destas consultas volta para você antes da resposta final: consultar_disponibilidade.',
    );
  });
});

describe('laço de leitura: escolha e execução', () => {
  const CONSULTAR = 'consultar_disponibilidade';
  const conversa = { id: CONVERSA, modoIa: 'shadow', pessoaId: PESSOA };

  it('entra no laço só a leitura liberada em "Faz sozinho" (e permitida pela rotina)', async () => {
    const ferramentas = [obterFerramenta(CONSULTAR), obterFerramenta('agendar_horario')];

    mocks.lerAutonomiasDoTenant.mockResolvedValue(
      new Map([
        [CONSULTAR, 'autonomo'],
        ['agendar_horario', 'autonomo'],
      ]),
    );

    expect(await leiturasDoLaco(TENANT, ferramentas)).toEqual([CONSULTAR]);
    expect(await leiturasDoLaco(TENANT, ferramentas, { [CONSULTAR]: 'sombra' })).toEqual([]);

    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[CONSULTAR, 'sombra']]));

    expect(await leiturasDoLaco(TENANT, ferramentas)).toEqual([]);
    expect(await leiturasDoLaco(TENANT, [obterFerramenta('agendar_horario')])).toEqual([]);
    expect(mocks.lerAutonomiasDoTenant).toHaveBeenCalledTimes(LEITURAS_DE_AUTONOMIA);
  });

  it('executa como o BOT, mesmo no modo sombra, e audita com a chave do laço', async () => {
    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[CONSULTAR, 'autonomo']]));
    mocks.agenda.resolverEscolhaDaAgenda.mockResolvedValue(resolvido(ANA, null));

    mocks.agenda.consultarDisponibilidade.mockResolvedValue({
      fuso: 'America/Sao_Paulo',
      horarios: [],
    });

    const resultado = await executarLeitura({
      tenantId: TENANT,
      conversa,
      rodadaId: RODADA_ATUAL,
      tentativa: 1,
      pedido: { nome: CONSULTAR, ordem: 0, entrada: { duracaoMinutos: DURACAO_MIN } },
    });

    expect(resultado).toMatchObject({ nome: CONSULTAR, situacao: 'executada' });
    expect(resultado.saida.mensagem).toBe('Não encontrei horário livre nesse período.');

    expect(mocks.registrarChamada).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        chave: `rodada:${RODADA_ATUAL}:leitura:1:0`,
        autonomia: 'autonomo',
        modoIa: 'shadow',
      }),
    );

    expect(mocks.registrarPasso).toHaveBeenCalledWith(
      TENANT,
      CHAMADA,
      expect.objectContaining({ tipo: 'executada' }),
      expect.any(Array),
    );
  });

  it('ferramenta de escrita pedida no laço: recusada, nada executa', async () => {
    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([['agendar_horario', 'autonomo']]));

    const resultado = await executarLeitura({
      tenantId: TENANT,
      conversa,
      rodadaId: RODADA_ATUAL,
      tentativa: 1,
      pedido: { nome: 'agendar_horario', ordem: 0, entrada: { inicio: '2026-12-16T15:00' } },
    });

    expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'ferramenta_desconhecida' });
    expect(mocks.agenda.reservarHorario).not.toHaveBeenCalled();
  });

  it('modo teste (simulador): lê de verdade e não grava', async () => {
    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[CONSULTAR, 'autonomo']]));
    mocks.agenda.resolverEscolhaDaAgenda.mockResolvedValue(resolvido(ANA, null));

    mocks.agenda.consultarDisponibilidade.mockResolvedValue({
      fuso: 'America/Sao_Paulo',
      horarios: [],
    });

    const resultado = await executarLeitura({
      tenantId: TENANT,
      conversa,
      rodadaId: null,
      tentativa: 1,
      pedido: { nome: CONSULTAR, ordem: 0, entrada: { duracaoMinutos: DURACAO_MIN } },
      teste: true,
    });

    expect(resultado.situacao).toBe('executada');
    expect(mocks.registrarChamada).not.toHaveBeenCalled();
  });

  it('lacoDaRodada: sem pedido, a 1ª resposta e nenhuma chamada a mais', async () => {
    const pedir = vi.fn();
    const executar = vi.fn();
    const resposta = {
      semIA: false,
      texto: '{"decisao":"responder","resposta":"oi"}',
      custoCentavos: 1,
    };

    expect(
      await lacoDaRodada({ resposta, elegiveis: [CONSULTAR], mensagens: [], executar, pedir }),
    ).toEqual({ resposta, laco: null, jaLidas: [] });

    expect(pedir).not.toHaveBeenCalled();
    expect(executar).not.toHaveBeenCalled();
  });
});

describe('bloco "Agendamentos do cliente"', () => {
  it('lista com o horário que o modelo cita, a pendente e de quem é; marcas do dono neutralizadas', () => {
    const pendente = reserva('2026-12-16', '15:00', {
      estado: 'pendente_confirmacao',
      expiraEm: '2026-12-16T13:30:00.000Z',
      recursoNome: 'Dra. <Ana>',
    });
    const bloco = blocoDaAgendaDoCliente({
      fuso: 'America/Sao_Paulo',
      itens: [pendente, reserva('2026-12-20', '10:00')],
      doBotNestaConversa: new Set([pendente.id]),
    });

    expect(bloco).toContain(
      '- 2026-12-16T15:00 (qua, 16/12 às 15:00): Consulta com Dra. Ana; aguardando o "sim" do cliente até 10:30 (reservado por você nesta conversa)',
    );

    expect(bloco).toContain(
      '- 2026-12-20T10:00 (dom, 20/12 às 10:00): Consulta com Dra. Ana; confirmado',
    );

    expect(bloco.match(/<agenda_do_cliente>/gu)).toHaveLength(1);
  });

  it('sem agendamento: "nenhum" e a regra de não confirmar o que não existe', () => {
    const bloco = blocoDaAgendaDoCliente({ fuso: 'UTC', itens: [], doBotNestaConversa: new Set() });

    expect(bloco).toContain('- nenhum');
    expect(bloco).toContain('não há o que confirmar');
  });

  it('S3-F05: o roteiro de cancelamento só entra com reserva e remarcação; a oferta feita aparece', () => {
    const marcada = reserva('2026-12-20', '10:00');
    const base = { fuso: 'UTC', itens: [marcada], doBotNestaConversa: new Set() };

    expect(blocoDaAgendaDoCliente(base)).not.toContain('Roteiro de cancelamento');

    expect(blocoDaAgendaDoCliente({ ...base, itens: [], roteiroDeRetencao: true })).not.toContain(
      'Roteiro de cancelamento',
    );

    const semOferta = blocoDaAgendaDoCliente({ ...base, roteiroDeRetencao: true });
    const comOferta = blocoDaAgendaDoCliente({
      ...base,
      roteiroDeRetencao: true,
      jaOferecidas: new Set([marcada.id]),
    });

    expect(semOferta).toContain('Roteiro de cancelamento');
    expect(semOferta).not.toContain('confirmado; você JÁ ofereceu remarcar');
    expect(comOferta).toContain('confirmado; você JÁ ofereceu remarcar');
  });
});
