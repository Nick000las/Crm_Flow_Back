import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  esvaziarCatalogo,
  listarFerramentas,
  registrarFerramenta,
  restaurarCatalogo,
} from '../catalogo.js';
import { autonomiaPelosAssuntos, processarPedidosDaRodada } from './executor.service.js';
import { executarLeitura } from './laco-de-leitura.service.js';

// Números dos casos (no-magic-numbers).
const VALOR_10 = 10;
const VALOR_5 = 5;

/**
 * S3-A07 (SOM-04) no motor: o nível "Bloqueado".
 * - Cada ação de produção em "Bloqueado" é recusada com `acao_bloqueada`, a chamada fica com a
 *   autonomia `bloqueado` (auditoria) e nada executa: no autopilot, no modo sombra, no modo
 *   observação e no simulador. "Bloqueado" vale mesmo para ação de teto `sombra`.
 * - O assunto "Dar desconto" limita o pedido que o toca (orçamento com desconto): bloqueado
 *   recusa com `acao_bloqueada`, "Nunca faz" com `ferramenta_nao_liberada`, "Pede aprovação"
 *   vira sugestão; o pedido sem desconto e o padrão (sem escolha) seguem como antes.
 * - A leitura em "Bloqueado" nunca roda no laço.
 */

const mocks = vi.hoisted(() => ({
  lerAutonomiasDoTenant: vi.fn(),
  registrarChamada: vi.fn(),
  registrarPasso: vi.fn(),
  lerChamada: vi.fn(),
  lerConversaDaFerramenta: vi.fn(),
  moduloAtivo: vi.fn(),
  featureAtiva: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  podeExecutar: vi.fn(),
  lerConfiguracao: vi.fn(),
  podeVerConversa: vi.fn(),
}));

vi.mock('../adapters/ferramentas.repository.js', () => ({
  lerAutonomiasDoTenant: mocks.lerAutonomiasDoTenant,
  registrarChamada: mocks.registrarChamada,
  registrarPasso: mocks.registrarPasso,
  lerChamada: mocks.lerChamada,
  lerConversaDaFerramenta: mocks.lerConversaDaFerramenta,
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: mocks.moduloAtivo }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ podeExecutar: mocks.podeExecutar }),
}));

vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js', () => ({
  lerConfiguracao: mocks.lerConfiguracao,
}));

vi.mock('#modules/nucleo/atendimento/inbox/visibilidade.js', () => ({
  podeVerConversa: mocks.podeVerConversa,
}));

const TENANT = randomUUID();
const BOT = randomUUID();
const RODADA = randomUUID();
const CHAMADA = randomUUID();
const autopilot = { id: randomUUID(), modoIa: 'autopilot', pessoaId: null };
const sombra = { ...autopilot, modoIa: 'shadow' };
const executar = vi.fn();

// O catálogo de produção, lido antes de cada teste trocar o catálogo.
restaurarCatalogo();

const PRODUCAO = listarFerramentas();

/**
 * A ação de produção com o metadado real (teto, reversível, gancho) e entrada simples.
 *
 * @param {(typeof PRODUCAO)[number]} real
 * @param {{ confirmacao?: boolean }} [opcoes]  o que o gancho responde (exige pessoa?)
 */
function registrarComoProducao(real, { confirmacao = true } = {}) {
  registrarFerramenta({
    nome: real.nome,
    descricao: real.descricao,
    entrada: z.object({}),
    saida: z.object({ ok: z.boolean() }),
    modulo: real.modulo,
    feature: real.feature,
    acaoC2: real.acaoC2,
    autonomiaPadrao: real.autonomiaPadrao,
    autonomiaMaxima: real.autonomiaMaxima,
    reversivel: real.reversivel,
    executar,
    ...(real.confirmacaoObrigatoria ? { confirmacaoObrigatoria: async () => confirmacao } : {}),
  });
}

/** @param {string} nome @param {object} entrada @param {object} [extra] */
const pedir = (nome, entrada, extra = {}) =>
  processarPedidosDaRodada({
    tenantId: TENANT,
    conversa: autopilot,
    rodadaId: RODADA,
    texto: JSON.stringify({
      decisao: 'responder',
      resposta: 'Ok',
      ferramentas: [{ nome, entrada }],
    }),
    oferecidas: [nome],
    ...extra,
  });

const passoDaChamada = () => mocks.registrarChamada.mock.calls.at(-1)?.[1].passo;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  esvaziarCatalogo();
  executar.mockResolvedValue({ ok: true });
  mocks.moduloAtivo.mockResolvedValue(true);
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.buscarUsuarioBot.mockResolvedValue(BOT);
  mocks.podeExecutar.mockResolvedValue(true);
  mocks.registrarChamada.mockResolvedValue({ nova: true, chamadaId: CHAMADA, situacao: null });
  mocks.registrarPasso.mockResolvedValue(true);
  mocks.lerConfiguracao.mockResolvedValue({ percentualMaximo: VALOR_10, porProduto: [] });
  mocks.podeVerConversa.mockReturnValue(true);
});

afterEach(() => {
  restaurarCatalogo();
  vi.restoreAllMocks();
});

describe('S3-A07: cada ação de produção em "Bloqueado"', () => {
  it('o catálogo de produção tem ações para testar', () => {
    expect(PRODUCAO.length).toBeGreaterThan(0);
  });

  describe.each(PRODUCAO.map((real) => [real.nome, real]))('%s', (nome, real) => {
    beforeEach(() => {
      registrarComoProducao(real);
      mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[nome, 'bloqueado']]));
    });

    it('autopilot: recusada com acao_bloqueada, autonomia "bloqueado" na auditoria', async () => {
      const [resultado] = await pedir(nome, {});

      expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'acao_bloqueada' });
      expect(passoDaChamada()).toEqual({ tipo: 'recusada', codigo: 'acao_bloqueada' });
      expect(mocks.registrarChamada.mock.calls.at(-1)[1].autonomia).toBe('bloqueado');
      expect(executar).not.toHaveBeenCalled();
    });

    it('modo sombra e modo observação: também recusada, nada executa nem vira sugestão', async () => {
      const [naSombra] = await pedir(nome, {}, { conversa: sombra });
      const [observada] = await pedir(nome, {}, { observacao: true });

      expect(naSombra.codigo).toBe('acao_bloqueada');
      expect(observada).toMatchObject({ situacao: 'recusada', codigo: 'acao_bloqueada' });
      expect(executar).not.toHaveBeenCalled();
      expect(mocks.registrarPasso).not.toHaveBeenCalled();
    });

    it('simulador (teste): diz que seria recusada, sem gravar', async () => {
      const [resultado] = await pedir(nome, {}, { teste: true });

      expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'acao_bloqueada' });
      expect(mocks.registrarChamada).not.toHaveBeenCalled();
    });
  });
});

describe('S3-A07: o assunto "Dar desconto" no pedido que o toca', () => {
  const ORCAR = 'orcar_exemplo';

  beforeEach(() => {
    registrarFerramenta({
      nome: ORCAR,
      descricao: 'Monta orçamento (só no teste).',
      entrada: z.object({ descontoPercentual: z.number().optional() }),
      saida: z.object({ ok: z.boolean() }),
      modulo: 'crm',
      autonomiaMaxima: 'autonomo',
      assuntos: (dados) => (dados?.descontoPercentual ? ['aplicar_desconto'] : []),
      executar,
    });
  });

  /** @param {Record<string, string>} niveis */
  const comNiveis = (niveis) =>
    mocks.lerAutonomiasDoTenant.mockResolvedValue(
      new Map(Object.entries({ [ORCAR]: 'autonomo', ...niveis })),
    );

  it.each([
    ['bloqueado', 'recusada', 'acao_bloqueada'],
    ['desligado', 'recusada', 'ferramenta_nao_liberada'],
    ['sombra', 'sugerida', undefined],
    ['autonomo', 'executada', null],
  ])('com desconto e o assunto em "%s": %s', async (nivel, situacao, codigo) => {
    comNiveis({ aplicar_desconto: nivel });

    const [resultado] = await pedir(ORCAR, { descontoPercentual: VALOR_5 });

    expect(resultado.situacao).toBe(situacao);

    if (codigo !== undefined) {
      expect(resultado.codigo ?? null).toBe(codigo);
    }

    expect(executar).toHaveBeenCalledTimes(situacao === 'executada' ? 1 : 0);
  });

  it('sem escolha do assunto (padrão): o pedido com desconto segue a autonomia da ação', async () => {
    comNiveis({});

    const [resultado] = await pedir(ORCAR, { descontoPercentual: VALOR_5 });

    expect(resultado.situacao).toBe('executada');
  });

  it('sem desconto, o assunto bloqueado não pesa: executa', async () => {
    comNiveis({ aplicar_desconto: 'bloqueado' });

    const [resultado] = await pedir(ORCAR, {});

    expect(resultado.situacao).toBe('executada');
  });

  it('o assunto só restringe: "Faz sozinho" no desconto não solta a ação em "Pede aprovação"', async () => {
    comNiveis({ [ORCAR]: 'sombra', aplicar_desconto: 'autonomo' });

    const [resultado] = await pedir(ORCAR, { descontoPercentual: VALOR_10 });

    expect(resultado.situacao).toBe('sugerida');
  });
});

describe('S3-A07: autonomiaPelosAssuntos (pura)', () => {
  const ferramenta = { assuntos: () => ['aplicar_desconto'] };
  const mapa = (nivel) => new Map([['aplicar_desconto', nivel]]);

  it('ferramenta em "Bloqueado" lança acao_bloqueada, mesmo sem assunto', () => {
    expect(() => autonomiaPelosAssuntos({}, {}, 'bloqueado', new Map())).toThrow(
      expect.objectContaining({ codigo: 'acao_bloqueada' }),
    );
  });

  it('assunto em "Pede aprovação" baixa "Faz sozinho" para sombra; sem assunto, nada muda', () => {
    expect(autonomiaPelosAssuntos(ferramenta, {}, 'autonomo', mapa('sombra'))).toBe('sombra');
    expect(autonomiaPelosAssuntos(ferramenta, {}, 'autonomo', new Map())).toBe('autonomo');
    expect(autonomiaPelosAssuntos({}, {}, 'autonomo', mapa('bloqueado'))).toBe('autonomo');
  });

  it('assunto que lança ao ler a entrada vale como nenhum assunto', () => {
    const quebrada = {
      assuntos: () => {
        throw new Error('x');
      },
    };

    expect(autonomiaPelosAssuntos(quebrada, {}, 'sombra', mapa('bloqueado'))).toBe('sombra');
  });
});

describe('S3-A07: leitura em "Bloqueado" nunca roda no laço', () => {
  it('executarLeitura recusa com acao_bloqueada e grava a autonomia "bloqueado"', async () => {
    restaurarCatalogo();

    const leitura = listarFerramentas().find((ferramenta) => ferramenta.leitura);

    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[leitura.nome, 'bloqueado']]));

    const resultado = await executarLeitura({
      tenantId: TENANT,
      conversa: autopilot,
      rodadaId: RODADA,
      tentativa: 1,
      pedido: { nome: leitura.nome, entrada: {}, ordem: 0 },
    });

    expect(resultado).toMatchObject({ codigo: 'acao_bloqueada' });
    expect(mocks.registrarChamada.mock.calls.at(-1)[1].autonomia).toBe('bloqueado');
  });
});
