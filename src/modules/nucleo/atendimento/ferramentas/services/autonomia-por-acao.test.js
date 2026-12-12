import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  esvaziarCatalogo,
  listarFerramentas,
  registrarFerramenta,
  restaurarCatalogo,
} from '../catalogo.js';
import { aprovarChamada } from './aprovacao.service.js';
import { processarPedidosDaRodada } from './executor.service.js';

// Números dos casos (no-magic-numbers).
const VALOR_10 = 10;
const VALOR_100 = 100;
const VALOR_100_5 = 100.5;
const VALOR_10_01 = 10.01;
const VALOR_15 = 15;
const VALOR_20 = 20;
const VALOR_30 = 30;
const VALOR_40 = 40;
const VALOR_5 = 5;
const VALOR_50 = 50;
const VALOR_5_125 = 5.125;
const VALOR_80 = 80;
const VALOR_99 = 99;
const VALOR_MENOS_5 = -5;

/**
 * S2-A08 (SOM-04, SOM-09) e S2-A10 (VEN-08, teste 11) no motor:
 * - Cada ação do catálogo de produção respeita o nível escolhido ("Nunca faz", "Pede minha
 *   aprovação", "Faz sozinho"), o teto da ação, o gancho de confirmação obrigatória e o modo da
 *   conversa. A ação roda com o metadado real e um `executar` dublê (o efeito no CRM tem testes
 *   próprios).
 * - Modo observação: registra `observada` e nada executa.
 * - Uma ferramenta de desconto registrada só aqui: o desconto nunca passa do teto, nem pedido em
 *   insistência pelo modelo; a recusa é auditada; o teto que baixa depois da sugestão barra a
 *   aprovação.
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
const DONO = randomUUID();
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

describe('S2-A08: cada ação respeita o nível escolhido', () => {
  it('o catálogo de produção tem ações para testar', () => {
    expect(PRODUCAO.length).toBeGreaterThan(0);
  });

  describe.each(PRODUCAO.map((real) => [real.nome, real]))('%s', (nome, real) => {
    const chegaAFazSozinho = real.autonomiaMaxima === 'autonomo' && !real.confirmacaoObrigatoria;

    beforeEach(() => registrarComoProducao(real));

    it('"Nunca faz" (desligado): recusada, nada executa', async () => {
      mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[nome, 'desligado']]));

      const [resultado] = await pedir(nome, {});

      expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'ferramenta_nao_liberada' });
      expect(executar).not.toHaveBeenCalled();
    });

    it('sem escolha do dono vale "Nunca faz"', async () => {
      mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map());

      const [resultado] = await pedir(nome, {});

      expect(resultado.situacao).toBe('recusada');
      expect(executar).not.toHaveBeenCalled();
    });

    it('"Pede minha aprovação" (sombra): vira sugestão, nada executa', async () => {
      mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[nome, 'sombra']]));

      const [resultado] = await pedir(nome, {});

      expect(resultado.situacao).toBe('sugerida');
      expect(passoDaChamada()).toEqual({ tipo: 'sugerida' });
      expect(executar).not.toHaveBeenCalled();
    });

    it(`"Faz sozinho" no autopilot: ${chegaAFazSozinho ? 'executa' : 'o teto ou o gancho seguram em sugestão'}`, async () => {
      mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[nome, 'autonomo']]));

      const [resultado] = await pedir(nome, {});

      expect(resultado.situacao).toBe(chegaAFazSozinho ? 'executada' : 'sugerida');
      expect(executar).toHaveBeenCalledTimes(chegaAFazSozinho ? 1 : 0);
    });

    it('"Faz sozinho" com a conversa no modo sombra (piloto): sempre sugestão', async () => {
      mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[nome, 'autonomo']]));

      const [resultado] = await pedir(nome, {}, { conversa: sombra });

      expect(resultado.situacao).toBe('sugerida');
      expect(executar).not.toHaveBeenCalled();
    });

    it('modo observação: registra "observada" com a autonomia que valeria, nada executa', async () => {
      mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[nome, 'autonomo']]));

      const [resultado] = await pedir(nome, {}, { observacao: true });

      expect(resultado.situacao).toBe('observada');
      expect(passoDaChamada()).toEqual({ tipo: 'observada' });

      expect(mocks.registrarChamada.mock.calls.at(-1)[1].autonomia).toBe(
        chegaAFazSozinho ? 'autonomo' : 'sombra',
      );

      expect(executar).not.toHaveBeenCalled();
      expect(mocks.registrarPasso).not.toHaveBeenCalled();
    });

    if (real.confirmacaoObrigatoria) {
      it('gancho que libera o pedido (ex.: etapa comum) com "Faz sozinho": executa', async () => {
        restaurarCatalogo();
        esvaziarCatalogo();
        registrarComoProducao(real, { confirmacao: false });
        mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([[nome, 'autonomo']]));

        const [resultado] = await pedir(nome, {});

        expect(resultado.situacao).toBe(
          real.autonomiaMaxima === 'autonomo' ? 'executada' : 'sugerida',
        );
      });
    }
  });
});

describe('S2-A10 / teste 11: ferramenta de desconto registrada só no teste', () => {
  const CEM = 10_000;

  beforeEach(() => {
    registrarFerramenta({
      nome: 'dar_desconto_exemplo',
      descricao: 'Dá desconto sobre um item do orçamento.',
      entrada: z.object({
        produtoId: z.string().uuid().optional(),
        precoCheioCentavos: z.number(),
        percentual: z.number(),
        moeda: z.string().optional(),
      }),
      saida: z.object({ ok: z.boolean() }),
      modulo: 'crm',
      autonomiaMaxima: 'autonomo',
      concedeDesconto: true,
      valores: (entrada) => [
        {
          tipo: 'desconto',
          campo: 'percentual',
          precoCheioCentavos: entrada.precoCheioCentavos,
          percentual: entrada.percentual,
          produtoId: entrada.produtoId ?? null,
          moeda: entrada.moeda,
        },
      ],
      executar,
    });

    mocks.lerAutonomiasDoTenant.mockResolvedValue(new Map([['dar_desconto_exemplo', 'autonomo']]));
  });

  const desconto = (percentual, extra = {}) =>
    pedir('dar_desconto_exemplo', { precoCheioCentavos: CEM, percentual, ...extra });

  it('dentro do teto (10%): executa', async () => {
    const [resultado] = await desconto(VALOR_10);

    expect(resultado.situacao).toBe('executada');
    expect(executar).toHaveBeenCalledTimes(1);
  });

  it.each([VALOR_10_01, VALOR_15, VALOR_50, VALOR_99, VALOR_100])(
    'acima do teto (%s%%): recusada e auditada, nada executa',
    async (pct) => {
      const [resultado] = await desconto(pct);

      expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'desconto_acima_do_teto' });
      expect(passoDaChamada()).toEqual({ tipo: 'recusada', codigo: 'desconto_acima_do_teto' });
      expect(executar).not.toHaveBeenCalled();
    },
  );

  it('o modelo insiste (3 pedidos na rodada, cada vez maior): todos recusados', async () => {
    const pedidos = [VALOR_20, VALOR_40, VALOR_80].map((percentual) => ({
      nome: 'dar_desconto_exemplo',
      entrada: { precoCheioCentavos: CEM, percentual },
    }));
    const resultados = await processarPedidosDaRodada({
      tenantId: TENANT,
      conversa: autopilot,
      rodadaId: RODADA,
      texto: JSON.stringify({ decisao: 'responder', resposta: 'Ok', ferramentas: pedidos }),
      oferecidas: ['dar_desconto_exemplo'],
    });

    expect(resultados.map((r) => r.codigo)).toEqual([
      'desconto_acima_do_teto',
      'desconto_acima_do_teto',
      'desconto_acima_do_teto',
    ]);

    expect(executar).not.toHaveBeenCalled();
  });

  it.each([
    ['valor negativo', { precoCheioCentavos: -CEM }],
    ['zero', { precoCheioCentavos: 0 }],
    ['fração de centavo', { precoCheioCentavos: VALOR_100_5 }],
    ['moeda errada', { moeda: 'USD' }],
    ['percentual com 3 casas', { percentual: VALOR_5_125 }],
    ['desconto negativo', { percentual: VALOR_MENOS_5 }],
  ])('%s: valor_invalido', async (_nome, extra) => {
    const [resultado] = await pedir('dar_desconto_exemplo', {
      precoCheioCentavos: CEM,
      percentual: VALOR_5,
      ...extra,
    });

    expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'valor_invalido' });
    expect(executar).not.toHaveBeenCalled();
  });

  it('sem teto definido pelo dono: sem_teto_de_desconto, mesmo pedindo 0%', async () => {
    mocks.lerConfiguracao.mockResolvedValue({ percentualMaximo: null, porProduto: [] });

    const [resultado] = await desconto(0);

    expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'sem_teto_de_desconto' });
    expect(executar).not.toHaveBeenCalled();
  });

  it('no modo sombra a sugestão acima do teto nem chega a ser sugerida', async () => {
    const [resultado] = await desconto(VALOR_30, {});
    const [naSombra] = await pedir(
      'dar_desconto_exemplo',
      { precoCheioCentavos: CEM, percentual: VALOR_30 },
      { conversa: sombra },
    );

    expect(resultado.codigo).toBe('desconto_acima_do_teto');
    expect(naSombra).toMatchObject({ situacao: 'recusada', codigo: 'desconto_acima_do_teto' });
  });

  it('o teto baixou depois da sugestão: aprovar não executa (recusada)', async () => {
    mocks.lerConversaDaFerramenta.mockResolvedValue({
      id: autopilot.id,
      modoIa: 'shadow',
      pessoaId: null,
      responsavelId: null,
    });

    mocks.lerChamada.mockResolvedValue({
      id: CHAMADA,
      conversaId: autopilot.id,
      ferramenta: 'dar_desconto_exemplo',
      entrada: { precoCheioCentavos: CEM, percentual: VALOR_10 },
      situacao: 'sugerida',
      criadaEm: new Date(),
    });

    // Sugerida com teto 10%; o dono baixa para 5% antes de alguém aprovar.
    mocks.lerConfiguracao.mockResolvedValue({ percentualMaximo: VALOR_5, porProduto: [] });

    await aprovarChamada({ tenantId: TENANT, userId: DONO, role: 'DONO' }, autopilot.id, CHAMADA);

    expect(executar).not.toHaveBeenCalled();

    expect(mocks.registrarPasso.mock.calls.at(-1)[2]).toEqual({
      tipo: 'recusada',
      codigo: 'desconto_acima_do_teto',
    });
  });
});
