import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { definirGanchoDePausarOBot } from './api-do-crm.js';
import { listarFerramentas, obterFerramenta } from './catalogo.js';
import { AUTONOMIAS, CODIGOS_DA_FERRAMENTA } from './constants.js';
import { ErroDeFerramenta } from './erros.js';
import { ferramentasParaOModelo, pedirFerramenta } from './services/executor.service.js';

/**
 * S2-A04 a S2-A06: as ferramentas `mover_etapa`, `criar_tarefa`, `atribuir_responsavel` e
 * `abrir_card_servico` no catálogo de produção (contrato, autonomia, liberação desligada por
 * padrão) e o que cada `executar` faz com a API pública do CRM (dublê).
 */

const mocks = vi.hoisted(() => ({
  api: {
    resolverMovimentoDeEtapa: vi.fn(),
    moverEtapaDaOportunidade: vi.fn(),
    criarTarefa: vi.fn(),
    atribuirResponsavel: vi.fn(),
    abrirCardDeServico: vi.fn(),
    podeExecutar: vi.fn(),
  },
  lerAutonomiasDoTenant: vi.fn(),
  registrarChamada: vi.fn(),
  registrarPasso: vi.fn(),
  moduloAtivo: vi.fn(),
  featureAtiva: vi.fn(),
  buscarUsuarioBot: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: () => mocks.api }));

vi.mock('./adapters/ferramentas.repository.js', () => ({
  lerAutonomiasDoTenant: mocks.lerAutonomiasDoTenant,
  registrarChamada: mocks.registrarChamada,
  registrarPasso: mocks.registrarPasso,
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: mocks.moduloAtivo }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

const TENANT = randomUUID();
const BOT = randomUUID();
const PESSOA = randomUUID();
const CONVERSA = randomUUID();
const DONO = randomUUID();
const CHAMADA = randomUUID();
const NEGOCIO = randomUUID();
const ator = { tenantId: TENANT, usuarioId: BOT, papel: 'BOT', origem: 'bot' };
const conversa = { id: CONVERSA, modoIa: 'autopilot', pessoaId: PESSOA };
const etapa = (key, categoria = 'aberto') => ({ key, label: key.toUpperCase(), categoria });

/** @param {Record<string, unknown>} extra */
const contexto = (extra = {}) => ({
  tenantId: TENANT,
  conversaId: CONVERSA,
  pessoaId: PESSOA,
  ator,
  chaveIdempotencia: CHAMADA,
  aprovadaPor: null,
  ...extra,
});

const pedido = (nome, entrada) => ({ nome, ordem: 0, entrada });

describe('catálogo de produção: contratos das ferramentas do CRM', () => {
  it.each([
    ['mover_etapa', 'oportunidade.mover', AUTONOMIAS.SOMBRA, AUTONOMIAS.AUTONOMO],
    ['criar_tarefa', 'atividade.criar', AUTONOMIAS.SOMBRA, AUTONOMIAS.AUTONOMO],
    ['atribuir_responsavel', 'responsavel.atribuir', AUTONOMIAS.SOMBRA, AUTONOMIAS.SOMBRA],
    ['abrir_card_servico', 'oportunidade.criar', AUTONOMIAS.SOMBRA, AUTONOMIAS.AUTONOMO],
  ])('%s: módulo crm, C2 %s, padrão %s e teto %s', (nome, acao, padrao, teto) => {
    expect(obterFerramenta(nome)).toMatchObject({
      nome,
      modulo: 'crm',
      feature: 'crm.assistente',
      acaoC2: acao,
      papel: 'BOT',
      autonomiaPadrao: padrao,
      autonomiaMaxima: teto,
      idempotente: true,
    });

    expect(obterFerramenta(nome).timeoutMs).toBeGreaterThan(0);
    expect(typeof obterFerramenta(nome).resumoParaHumano).toBe('function');
  });

  it('as quatro estão no catálogo, ao lado das demais', () => {
    expect(listarFerramentas().map((f) => f.nome)).toEqual(
      expect.arrayContaining([
        'mover_etapa',
        'criar_tarefa',
        'atribuir_responsavel',
        'abrir_card_servico',
      ]),
    );
  });

  it('a entrada é estrita: chave a mais, id ruim e prazo sem fuso são recusados', () => {
    const mover = obterFerramenta('mover_etapa').entrada;
    const tarefa = obterFerramenta('criar_tarefa').entrada;

    expect(mover.safeParse({ etapa: 'ganho', tenantId: randomUUID() }).success).toBe(false);
    expect(mover.safeParse({ etapa: 'ganho', oportunidadeId: 'x' }).success).toBe(false);
    expect(mover.safeParse({ etapa: 'ganho' }).success).toBe(true);
    expect(tarefa.safeParse({ titulo: 'Ligar', prazo: 'amanhã' }).success).toBe(false);

    expect(tarefa.safeParse({ titulo: 'Ligar', prazo: '2030-01-01T10:00:00-03:00' }).success).toBe(
      true,
    );
  });

  it('o resumo para o humano é uma frase em português, sem ids', () => {
    expect(obterFerramenta('mover_etapa').resumoParaHumano({ etapa: 'Ganho' })).toBe(
      'Mover o negócio para a etapa "Ganho"',
    );

    expect(
      obterFerramenta('mover_etapa').resumoParaHumano({ etapa: 'Perdido', motivoPerda: 'Preço' }),
    ).toContain('motivo da perda: Preço');

    expect(
      obterFerramenta('criar_tarefa').resumoParaHumano({
        titulo: 'Ligar',
        prazo: '2030-01-01T10:00:00-03:00',
      }),
    ).toMatch(/^Criar a tarefa "Ligar" até /);

    expect(obterFerramenta('abrir_card_servico').resumoParaHumano({ funil: 'Suporte' })).toContain(
      'Suporte',
    );

    expect(
      obterFerramenta('atribuir_responsavel').resumoParaHumano({ responsavelId: DONO }),
    ).not.toContain(DONO);
  });
});

describe('nada executa sem o dono liberar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    mocks.moduloAtivo.mockResolvedValue(true);
    mocks.featureAtiva.mockResolvedValue(true);
    mocks.buscarUsuarioBot.mockResolvedValue(BOT);
    mocks.api.podeExecutar.mockResolvedValue(true);
    mocks.registrarPasso.mockResolvedValue(true);
    mocks.registrarChamada.mockResolvedValue({ nova: true, chamadaId: CHAMADA, situacao: null });
  });

  afterEach(() => vi.restoreAllMocks());

  it('sem linha de configuração: o modelo não vê as ferramentas e o pedido é recusado', async () => {
    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map());

    expect(await ferramentasParaOModelo(TENANT)).toEqual([]);

    const resultado = await pedirFerramenta({
      tenantId: TENANT,
      conversa,
      rodadaId: randomUUID(),
      pedido: pedido('mover_etapa', { etapa: 'ganho' }),
    });

    expect(resultado).toMatchObject({
      situacao: 'recusada',
      codigo: CODIGOS_DA_FERRAMENTA.NAO_LIBERADA,
    });

    expect(mocks.api.moverEtapaDaOportunidade).not.toHaveBeenCalled();
  });

  it('liberada como "Faz sozinho", mover para ganho vira sugestão e não executa (decisão 7)', async () => {
    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([['mover_etapa', 'autonomo']]));
    mocks.api.resolverMovimentoDeEtapa.mockResolvedValue({ exigeConfirmacaoHumana: true });

    const resultado = await pedirFerramenta({
      tenantId: TENANT,
      conversa,
      rodadaId: randomUUID(),
      pedido: pedido('mover_etapa', { etapa: 'ganho' }),
    });

    expect(resultado.situacao).toBe('sugerida');
    expect(mocks.registrarChamada.mock.calls[0][1]).toMatchObject({ autonomia: 'sombra' });
    expect(mocks.api.moverEtapaDaOportunidade).not.toHaveBeenCalled();
  });

  it('liberada como "Faz sozinho", mover entre etapas abertas executa sozinha', async () => {
    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([['mover_etapa', 'autonomo']]));
    mocks.api.resolverMovimentoDeEtapa.mockResolvedValue({ exigeConfirmacaoHumana: false });

    mocks.api.moverEtapaDaOportunidade.mockResolvedValue({
      oportunidadeId: NEGOCIO,
      mudou: true,
      de: etapa('novo'),
      para: etapa('proposta'),
      pararBot: false,
    });

    const resultado = await pedirFerramenta({
      tenantId: TENANT,
      conversa,
      rodadaId: randomUUID(),
      pedido: pedido('mover_etapa', { etapa: 'proposta' }),
    });

    expect(resultado.situacao).toBe('executada');
    expect(mocks.api.moverEtapaDaOportunidade).toHaveBeenCalledTimes(1);
  });

  it('a pré-checagem que falha (etapa inexistente, API fora) também vira sugestão', async () => {
    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([['mover_etapa', 'autonomo']]));
    mocks.api.resolverMovimentoDeEtapa.mockRejectedValue(new Error('falhou'));

    const resultado = await pedirFerramenta({
      tenantId: TENANT,
      conversa,
      rodadaId: randomUUID(),
      pedido: pedido('mover_etapa', { etapa: 'proposta' }),
    });

    expect(resultado.situacao).toBe('sugerida');
    expect(mocks.api.moverEtapaDaOportunidade).not.toHaveBeenCalled();
  });

  it('atribuir_responsavel nunca passa de sugestão, mesmo com "Faz sozinho"', async () => {
    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([['atribuir_responsavel', 'autonomo']]));

    const resultado = await pedirFerramenta({
      tenantId: TENANT,
      conversa,
      rodadaId: randomUUID(),
      pedido: pedido('atribuir_responsavel', { responsavelId: DONO }),
    });

    expect(resultado.situacao).toBe('sugerida');
    expect(mocks.api.atribuirResponsavel).not.toHaveBeenCalled();
  });
});

describe('executar: o que cada ferramenta pede ao CRM', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    definirGanchoDePausarOBot(async () => false);
  });

  it('mover_etapa: manda a pessoa da conversa e quem aprovou; devolve etapa anterior e nova', async () => {
    mocks.api.moverEtapaDaOportunidade.mockResolvedValue({
      oportunidadeId: NEGOCIO,
      mudou: true,
      de: etapa('novo'),
      para: etapa('ganho', 'ganho'),
      pararBot: false,
    });

    const saida = await obterFerramenta('mover_etapa').executar(
      contexto({ entrada: { etapa: 'Ganho' }, aprovadaPor: DONO }),
    );

    expect(mocks.api.moverEtapaDaOportunidade).toHaveBeenCalledWith(
      ator,
      { etapa: 'Ganho', pessoaId: PESSOA },
      { aprovadoPorId: DONO },
    );

    expect(saida).toEqual({
      oportunidadeId: NEGOCIO,
      mudou: true,
      etapaAnterior: { chave: 'novo', nome: 'NOVO', categoria: 'aberto' },
      etapaNova: { chave: 'ganho', nome: 'GANHO', categoria: 'ganho' },
      botPausado: false,
    });

    expect(obterFerramenta('mover_etapa').saida.safeParse(saida).success).toBe(true);
  });

  it('mover_etapa: o bot só pausa se uma pessoa aprovou e a etapa pede a parada', async () => {
    const pausar = vi.fn().mockResolvedValue(true);

    definirGanchoDePausarOBot(pausar);

    mocks.api.moverEtapaDaOportunidade.mockResolvedValue({
      oportunidadeId: NEGOCIO,
      mudou: true,
      de: etapa('novo'),
      para: etapa('humano'),
      pararBot: true,
    });

    const ferramenta = obterFerramenta('mover_etapa');
    const semAprovacao = await ferramenta.executar(contexto({ entrada: { etapa: 'humano' } }));

    expect(semAprovacao.botPausado).toBe(false);
    expect(pausar).not.toHaveBeenCalled();

    const aprovada = await ferramenta.executar(
      contexto({ entrada: { etapa: 'humano' }, aprovadaPor: DONO }),
    );

    expect(aprovada.botPausado).toBe(true);

    expect(pausar).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      usuarioId: DONO,
      etapa: 'HUMANO',
    });
  });

  it('mover_etapa: etapa que não para o bot nunca pausa (o bot não se cala sozinho)', async () => {
    const pausar = vi.fn().mockResolvedValue(true);

    definirGanchoDePausarOBot(pausar);

    mocks.api.moverEtapaDaOportunidade.mockResolvedValue({
      oportunidadeId: NEGOCIO,
      mudou: true,
      de: etapa('novo'),
      para: etapa('proposta'),
      pararBot: false,
    });

    const saida = await obterFerramenta('mover_etapa').executar(
      contexto({ entrada: { etapa: 'proposta' }, aprovadaPor: DONO }),
    );

    expect(saida.botPausado).toBe(false);
    expect(pausar).not.toHaveBeenCalled();
  });

  it('conversa sem pessoa do CRM: nenhuma ferramenta executa', async () => {
    for (const [nome, entrada] of [
      ['mover_etapa', { etapa: 'ganho' }],
      ['criar_tarefa', { titulo: 'Ligar', prazo: '2030-01-01T10:00:00-03:00' }],
      ['atribuir_responsavel', { responsavelId: DONO }],
      ['abrir_card_servico', { funil: 'Suporte' }],
    ]) {
      await expect(
        obterFerramenta(nome).executar(contexto({ pessoaId: null, entrada })),
      ).rejects.toBeInstanceOf(ErroDeFerramenta);
    }
  });

  it('criar_tarefa: usa o id da chamada como chave de idempotência', async () => {
    const prazo = new Date('2030-01-01T13:00:00Z');

    mocks.api.criarTarefa.mockResolvedValue({
      criada: true,
      tarefa: { id: NEGOCIO, titulo: 'Ligar', prazo, responsavel: null, oportunidadeId: null },
    });

    const saida = await obterFerramenta('criar_tarefa').executar(
      contexto({ entrada: { titulo: 'Ligar', prazo: prazo.toISOString(), responsavelId: DONO } }),
    );

    expect(mocks.api.criarTarefa).toHaveBeenCalledWith(ator, PESSOA, {
      titulo: 'Ligar',
      prazo: prazo.toISOString(),
      responsavelId: DONO,
      chave: CHAMADA,
    });

    expect(obterFerramenta('criar_tarefa').saida.safeParse(saida).success).toBe(true);
  });

  it('abrir_card_servico: devolve se criou e em que funil e etapa', async () => {
    const funil = { id: randomUUID(), nome: 'Suporte' };

    mocks.api.abrirCardDeServico.mockResolvedValue({
      criada: false,
      funil,
      oportunidade: { id: NEGOCIO, statusKey: 'novo', etapa: 'novo' },
    });

    const saida = await obterFerramenta('abrir_card_servico').executar(
      contexto({ entrada: { funil: 'Suporte' } }),
    );

    expect(saida).toEqual({ criada: false, oportunidadeId: NEGOCIO, funil, etapa: 'novo' });
    expect(obterFerramenta('abrir_card_servico').saida.safeParse(saida).success).toBe(true);
  });

  it('atribuir_responsavel: repassa o alvo e o negócio', async () => {
    mocks.api.atribuirResponsavel.mockResolvedValue({
      alvo: 'pessoa',
      oportunidadeId: null,
      responsavel: { id: DONO, nome: 'Dono' },
      mudou: true,
    });

    const saida = await obterFerramenta('atribuir_responsavel').executar(
      contexto({ entrada: { responsavelId: DONO, alvo: 'pessoa' } }),
    );

    expect(mocks.api.atribuirResponsavel).toHaveBeenCalledWith(ator, PESSOA, {
      responsavelId: DONO,
      alvo: 'pessoa',
    });

    expect(obterFerramenta('atribuir_responsavel').saida.safeParse(saida).success).toBe(true);
  });
});
