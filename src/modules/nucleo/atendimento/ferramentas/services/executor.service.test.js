import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { esvaziarCatalogo, registrarFerramenta, restaurarCatalogo } from '../catalogo.js';
import { LIMITES_DAS_FERRAMENTAS } from '../constants.js';
import {
  ferramentasParaOModelo,
  processarPedidosDaRodada,
  SITUACAO_EXECUTARIA,
} from './executor.service.js';

/**
 * S2-A01 (C13), teste 7 da sprint 2: uma ferramenta só roda se estiver liberada para o tenant
 * (módulo, flag, liberação e C2) e para a autonomia; com autonomia `sombra` (ou conversa fora do
 * autopilot) nunca executa sem aprovação. Persistência e CRM são dublês.
 */

const mocks = vi.hoisted(() => ({
  lerAutonomiasDoTenant: vi.fn(),
  registrarChamada: vi.fn(),
  registrarPasso: vi.fn(),
  moduloAtivo: vi.fn(),
  featureAtiva: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  podeExecutar: vi.fn(),
}));

vi.mock('../adapters/ferramentas.repository.js', () => ({
  lerAutonomiasDoTenant: mocks.lerAutonomiasDoTenant,
  registrarChamada: mocks.registrarChamada,
  registrarPasso: mocks.registrarPasso,
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: mocks.moduloAtivo }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ podeExecutar: mocks.podeExecutar }),
}));

const TIMEOUT_MS = 50;
const GRANDE_DEMAIS = LIMITES_DAS_FERRAMENTAS.ENTRADA_BYTES + 1;
const TENANT = randomUUID();
const BOT = randomUUID();
const RODADA = randomUUID();
const CHAMADA = randomUUID();
const ETAPA = randomUUID();
const conversaAutopilot = { id: randomUUID(), modoIa: 'autopilot', pessoaId: null };
const conversaSombra = { ...conversaAutopilot, modoIa: 'shadow' };

const executar = vi.fn();

const pedir = (pedidos) =>
  JSON.stringify({ decisao: 'responder', resposta: 'Ok', ferramentas: pedidos });
const mover = (entrada = { etapaId: ETAPA }) => ({ nome: 'mover_etapa', entrada });

/** @param {object} [extra] */
function registrar(extra = {}) {
  registrarFerramenta({
    nome: 'mover_etapa',
    descricao: 'Move a oportunidade para outra etapa.',
    entrada: z.object({ etapaId: z.string().uuid() }),
    saida: z.object({ movida: z.boolean() }),
    modulo: 'crm',
    feature: 'crm.assistente',
    acaoC2: 'oportunidade.mover',
    timeoutMs: TIMEOUT_MS,
    executar,
    ...extra,
  });
}

/** @param {object} [rodada] */
const processar = (rodada) =>
  processarPedidosDaRodada({
    tenantId: TENANT,
    conversa: conversaAutopilot,
    rodadaId: RODADA,
    texto: pedir([mover()]),
    oferecidas: ['mover_etapa'],
    ...rodada,
  });

const ultimoPasso = () => mocks.registrarPasso.mock.calls.at(-1)?.[2];
const passoDaChamada = () => mocks.registrarChamada.mock.calls.at(-1)?.[1].passo;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  esvaziarCatalogo();
  registrar();
  executar.mockResolvedValue({ movida: true });
  mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([['mover_etapa', 'autonomo']]));
  mocks.moduloAtivo.mockResolvedValue(true);
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.buscarUsuarioBot.mockResolvedValue(BOT);
  mocks.podeExecutar.mockResolvedValue(true);
  mocks.registrarChamada.mockResolvedValue({ nova: true, chamadaId: CHAMADA, situacao: null });
  mocks.registrarPasso.mockResolvedValue(true);
});

afterEach(() => {
  restaurarCatalogo();
  vi.restoreAllMocks();
});

describe('teste 7: ferramenta só roda se liberada', () => {
  it('liberada, autônoma e em autopilot: executa uma vez, como o BOT do tenant', async () => {
    const [resultado] = await processar();

    expect(resultado).toMatchObject({ situacao: 'executada', chamadaId: CHAMADA });
    expect(executar).toHaveBeenCalledTimes(1);

    expect(executar.mock.calls[0][0]).toMatchObject({
      tenantId: TENANT,
      conversaId: conversaAutopilot.id,
      entrada: { etapaId: ETAPA },
      chaveIdempotencia: CHAMADA,
      ator: { tenantId: TENANT, usuarioId: BOT, papel: 'BOT', origem: 'bot' },
    });

    expect(mocks.podeExecutar).toHaveBeenCalledWith(
      expect.objectContaining({ papel: 'BOT' }),
      'oportunidade.mover',
    );

    expect(ultimoPasso()).toMatchObject({ tipo: 'executada', saida: { movida: true } });

    expect(mocks.registrarPasso.mock.calls.at(-1)[3][0]).toMatchObject({
      tipo: 'conversa.ferramenta_executada',
      payload: { chamadaId: CHAMADA, ferramenta: 'mover_etapa' },
    });
  });

  it.each([
    [
      'não liberada pelo tenant',
      () => mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map()),
      'ferramenta_nao_liberada',
    ],
    [
      'desligada pelo tenant',
      () => mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([['mover_etapa', 'desligado']])),
      'ferramenta_nao_liberada',
    ],
    ['fora do C2', () => mocks.podeExecutar.mockResolvedValue(false), 'sem_permissao'],
    [
      'módulo não contratado',
      () => mocks.moduloAtivo.mockResolvedValue(false),
      'modulo_nao_contratado',
    ],
    ['flag desligada', () => mocks.featureAtiva.mockResolvedValue(false), 'feature_desligada'],
    ['tenant sem BOT', () => mocks.buscarUsuarioBot.mockResolvedValue(null), 'ator_indisponivel'],
  ])('%s: recusa com erro claro, audita e nada executa', async (_, preparar, codigo) => {
    preparar();

    const [resultado] = await processar();

    expect(resultado).toMatchObject({ situacao: 'recusada', codigo });
    expect(executar).not.toHaveBeenCalled();
    expect(passoDaChamada()).toEqual({ tipo: 'recusada', codigo });
    expect(mocks.registrarChamada.mock.calls[0][1]).toMatchObject({ autonomia: 'desligado' });
  });

  it('autonomia sombra: vira sugestão e não executa', async () => {
    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([['mover_etapa', 'sombra']]));

    const [resultado] = await processar();

    expect(resultado).toMatchObject({ situacao: 'sugerida', chamadaId: CHAMADA });
    expect(executar).not.toHaveBeenCalled();
    expect(passoDaChamada()).toEqual({ tipo: 'sugerida' });

    expect(mocks.registrarChamada.mock.calls[0][1]).toMatchObject({
      autonomia: 'sombra',
      entrada: { etapaId: ETAPA },
    });
  });

  it('conversa em modo sombra (piloto): mesmo "Faz sozinho" vira sugestão', async () => {
    const [resultado] = await processar({ conversa: conversaSombra });

    expect(resultado.situacao).toBe('sugerida');
    expect(executar).not.toHaveBeenCalled();
  });

  it('ferramenta irreversível: sugestão mesmo em autopilot', async () => {
    esvaziarCatalogo();
    registrar({ reversivel: false });

    const [resultado] = await processar();

    expect(resultado.situacao).toBe('sugerida');
    expect(executar).not.toHaveBeenCalled();
  });
});

describe('validação, limites e falhas', () => {
  it.each([
    ['entrada fora do schema', { etapaId: 'nao-e-uuid' }, 'entrada_invalida'],
    ['chave a mais (strict)', { etapaId: ETAPA, sql: 'DROP TABLE x' }, 'entrada_invalida'],
    ['entrada grande demais', { etapaId: 'x'.repeat(GRANDE_DEMAIS) }, 'entrada_grande_demais'],
  ])('%s: recusa sem executar', async (_, entrada, codigo) => {
    const [resultado] = await processar({ texto: pedir([mover(entrada)]) });

    expect(resultado).toMatchObject({ situacao: 'recusada', codigo });
    expect(executar).not.toHaveBeenCalled();
  });

  it('ferramenta desconhecida: recusa com o nome reduzido a código', async () => {
    const [resultado] = await processar({ texto: pedir([{ nome: 'rm -rf /', entrada: {} }]) });

    expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'ferramenta_desconhecida' });
    expect(mocks.registrarChamada.mock.calls[0][1].ferramenta).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it('mais de 3 pedidos: os excedentes são recusados por limite da rodada', async () => {
    mocks.registrarChamada.mockImplementation(async () => ({
      nova: true,
      chamadaId: randomUUID(),
      situacao: null,
    }));

    const resultados = await processar({ texto: pedir([mover(), mover(), mover(), mover()]) });

    expect(resultados.map((r) => r.situacao)).toEqual([
      'executada',
      'executada',
      'executada',
      'recusada',
    ]);

    expect(resultados[3].codigo).toBe('limite_da_rodada');
    expect(executar).toHaveBeenCalledTimes(LIMITES_DAS_FERRAMENTAS.POR_RODADA);
  });

  it('timeout: falha tipada `tempo_esgotado` e o sinal é abortado', async () => {
    let sinal;

    executar.mockImplementation(({ sinal: s }) => {
      sinal = s;

      return new Promise(() => {});
    });

    const [resultado] = await processar();

    expect(resultado).toMatchObject({ situacao: 'falhou', codigo: 'tempo_esgotado' });
    expect(sinal.aborted).toBe(true);
    expect(ultimoPasso()).toMatchObject({ tipo: 'falhou', codigo: 'tempo_esgotado' });
  });

  it('erro da ferramenta: `falha_na_execucao`; 403 da API dona: `sem_permissao`', async () => {
    executar.mockRejectedValueOnce(new Error('segredo interno'));

    expect((await processar())[0]).toMatchObject({ codigo: 'falha_na_execucao' });

    executar.mockRejectedValueOnce(
      Object.assign(new Error('x'), { statusCode: HTTP_STATUS.FORBIDDEN }),
    );

    expect((await processar())[0]).toMatchObject({ codigo: 'sem_permissao' });
  });

  it('saída fora do schema: `saida_invalida` e nada de evento', async () => {
    executar.mockResolvedValue({ outra: 'coisa' });

    const [resultado] = await processar();

    expect(resultado).toMatchObject({ situacao: 'falhou', codigo: 'saida_invalida' });
    expect(mocks.registrarPasso.mock.calls.at(-1)[3]).toBeUndefined();
  });

  it('idempotência: a mesma rodada repetida não executa de novo', async () => {
    mocks.registrarChamada.mockResolvedValue({
      nova: false,
      chamadaId: CHAMADA,
      situacao: 'executada',
    });

    const [resultado] = await processar();

    expect(resultado.situacao).toBe('executada');
    expect(executar).not.toHaveBeenCalled();
  });
});

describe('sem ferramenta, nada muda', () => {
  it('nada oferecido ao modelo: ignora a chave `ferramentas` sem tocar no banco', async () => {
    expect(await processar({ oferecidas: [] })).toEqual([]);
    expect(mocks.registrarChamada).not.toHaveBeenCalled();
  });

  it('catálogo vazio: nenhuma ferramenta para o modelo e nenhuma consulta', async () => {
    esvaziarCatalogo();

    expect(await ferramentasParaOModelo(TENANT)).toEqual([]);
    expect(mocks.lerAutonomiasDoTenant).not.toHaveBeenCalled();
  });

  it('o modelo vê só as liberadas e disponíveis', async () => {
    registrarFerramenta({
      nome: 'outra',
      descricao: 'Outra.',
      entrada: z.object({}),
      saida: z.unknown(),
      modulo: 'agenda',
      executar,
    });

    expect((await ferramentasParaOModelo(TENANT)).map((f) => f.nome)).toEqual(['mover_etapa']);

    mocks.podeExecutar.mockResolvedValue(false);

    expect(await ferramentasParaOModelo(TENANT)).toEqual([]);
  });

  it('modo teste (simulador): diz o que faria, sem gravar nem executar', async () => {
    const resultados = await processar({ teste: true, rodadaId: null });

    expect(resultados).toEqual([{ nome: 'mover_etapa', situacao: SITUACAO_EXECUTARIA }]);
    expect(executar).not.toHaveBeenCalled();
    expect(mocks.registrarChamada).not.toHaveBeenCalled();
  });
});
