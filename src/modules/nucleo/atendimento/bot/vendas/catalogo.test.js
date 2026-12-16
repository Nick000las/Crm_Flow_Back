import { describe, expect, it } from 'vitest';

import { montarMensagensParaIA } from '../decisao.js';
import { precedenciaDaRodada } from '../precedencia/da-rodada.js';
import { conferirAfirmacoes, montarFontesDaTrava } from '../trava-comercial/afirmacoes.js';
import {
  blocoDoCatalogo,
  descricaoDoItemParaFontes,
  linhaDoItem,
  precosDoItem,
  textoDoItemParaFontes,
  tokensEstimados,
} from './catalogo.js';
import { LIMITES_DO_CATALOGO_NO_PROMPT as L } from './constants.js';
import { precosProibidos } from './preco.js';

/**
 * S2-AJ02: o catálogo estruturado no bot. Prompt compacto com composição explícita (teto de itens
 * e de caracteres, medido antes×depois), item relevante primeiro, e o catálogo como fonte de
 * autoridade da trava (AJ09), da precedência (AJ08) e da regra de preço (VEN-04).
 */

const KIT_PRO_CENTAVOS = 120_000;
const KIT_ESPECIAL_CENTAVOS = 100_000;
const SUPORTE_CENTAVOS = 5_000;
const PLANO_A_CENTAVOS = 12_990;
const CONSULTORIA_ESPECIAL = 10_000;
const CONSULTORIA_NORMAL = 15_000;
const INVENTADO = 90_000;
const PRAZO_DIAS = 5;
const DOBRO = 2;
const EXCEDENTE = 10;
const CINQUENTA = 50;
const REPETICOES = 6;
const PRECO_BASE = 9_990;
const CENTAVOS_POR_REAL = 100;
const CASAS = 2;
const FOLGA_DE_TOKENS = 100;
const TOKENS_A_MAIS_DA_COMPOSICAO = 40;

const KIT_PRO = Object.freeze({
  id: '00000000-0000-4000-8000-0000000000a1',
  nome: 'Kit Pro',
  descricao: 'Kit completo para escritório',
  preco: { centavos: KIT_PRO_CENTAVOS, aPartirDe: false },
  tipo: 'produto',
  composicao: [
    {
      nome: 'Ar-condicionado',
      inclusao: 'incluso',
      precoAdicionalCentavos: null,
      quantidade: null,
    },
    { nome: 'Instalação', inclusao: 'incluso', precoAdicionalCentavos: null, quantidade: null },
    {
      nome: 'Suporte estendido',
      inclusao: 'opcional',
      precoAdicionalCentavos: SUPORTE_CENTAVOS,
      quantidade: null,
    },
    { nome: 'Frete', inclusao: 'nao_incluso', precoAdicionalCentavos: null, quantidade: null },
  ],
  prazo: { texto: '5 dias úteis', valor: PRAZO_DIAS, unidade: 'dias' },
});

const LEGADO = Object.freeze({
  nome: 'Plano A',
  descricao: 'Sob medida',
  preco: { centavos: PLANO_A_CENTAVOS, aPartirDe: true },
});

const CONTEXTO = Object.freeze({
  persona: { nomeAssistente: 'Bia', tom: 'neutro', usarEmoji: false },
  empresa: { nome: 'Loja' },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
});

describe('linha do item no prompt', () => {
  it('composição explícita: inclui, opcional com preço, não inclui e prazo', () => {
    expect(linhaDoItem(KIT_PRO)).toBe(
      '- Kit Pro (R$ 1.200,00): Kit completo para escritório; inclui: Ar-condicionado, Instalação; ' +
        'opcional: Suporte estendido (+R$ 50,00); não inclui: Frete; prazo: 5 dias úteis',
    );
  });

  it('item sem estrutura (C3 v2) sai como antes', () => {
    expect(linhaDoItem(LEGADO)).toBe('- Plano A (a partir de R$ 129,90): Sob medida');

    expect(linhaDoItem({ nome: 'Projeto', descricao: null, preco: null })).toBe(
      '- Projeto (sob consulta)',
    );
  });

  it('preço especial vigente: o especial, até quando, e o normal; com unidade', () => {
    const linha = linhaDoItem({
      nome: 'Consultoria',
      descricao: null,
      preco: { centavos: CONSULTORIA_ESPECIAL, aPartirDe: false },
      precoCheio: CONSULTORIA_NORMAL,
      especialAte: '2026-12-20T03:00:00.000Z',
      unidade: 'hora',
    });

    expect(linha).toBe(
      '- Consultoria (R$ 100,00 por hora, preço especial até 20/12; normal R$ 150,00)',
    );
  });

  it('descrição curta tem preferência e a longa é cortada', () => {
    expect(linhaDoItem({ ...LEGADO, descricaoCurta: 'Resumo' })).toContain(': Resumo');

    expect(linhaDoItem({ ...LEGADO, descricao: 'x'.repeat(L.DESCRICAO * DOBRO) })).toContain(
      `${'x'.repeat(L.DESCRICAO)}…`,
    );
  });
});

describe('bloco do catálogo', () => {
  it('o item relevante à pergunta vem primeiro; empate mantém a ordem do dono', () => {
    const bloco = blocoDoCatalogo(
      [
        { nome: 'Plano A', descricao: null, preco: null },
        { nome: 'Plano B', descricao: null, preco: null },
        KIT_PRO,
      ],
      { pergunta: 'Quanto custa o kit pro?' },
    );
    const itens = bloco.filter((linha) => linha.startsWith('- '));

    expect(itens.map((linha) => linha.split(' (')[0])).toEqual([
      '- Kit Pro',
      '- Plano A',
      '- Plano B',
    ]);

    expect(bloco.join('\n')).toContain('Nunca ofereça como opcional pago o que está incluso');
  });

  it('teto de itens e aviso do que ficou de fora', () => {
    const muitos = Array.from({ length: L.ITENS + EXCEDENTE }, (_, i) => ({
      nome: `Item ${i}`,
      descricao: null,
      preco: { centavos: CENTAVOS_POR_REAL * (i + 1), aPartirDe: false },
    }));
    const bloco = blocoDoCatalogo(muitos);

    expect(bloco.filter((linha) => linha.startsWith('- '))).toHaveLength(L.ITENS);
    expect(bloco.at(-1)).toContain('+10 itens fora desta lista');
  });

  it('teto de caracteres', () => {
    const longos = Array.from({ length: L.ITENS }, (_, i) => ({
      ...KIT_PRO,
      nome: `Kit ${i}`,
      descricao: 'd'.repeat(L.DESCRICAO),
    }));
    const itens = blocoDoCatalogo(longos).filter((linha) => linha.startsWith('- '));

    expect(itens.join('\n').length).toBeLessThanOrEqual(L.CARACTERES + itens.length);
  });

  it('o prompt do orquestrador usa o bloco novo com a última pergunta do cliente', () => {
    const [sistema] = montarMensagensParaIA({
      contexto: CONTEXTO,
      humano: { disponivel: true, proximaAbertura: null },
      pessoa: null,
      catalogo: [LEGADO, KIT_PRO],
      historico: [{ direcao: 'entrada', tipo: 'texto', texto: 'tem o kit pro?' }],
    });

    expect(sistema.content.indexOf('- Kit Pro')).toBeLessThan(sistema.content.indexOf('- Plano A'));
    expect(sistema.content).toContain('opcional: Suporte estendido (+R$ 50,00)');
  });
});

describe('medição de tokens (antes × depois)', () => {
  /** O bloco como era antes do S2-AJ02 (decisao.js): todos os itens, descrição inteira. */
  const blocoAntigo = (catalogo) =>
    [
      '',
      'Produtos e serviços (o que não está aqui não tem preço prometido):',
      ...catalogo.map(
        (item) =>
          `- ${item.nome} (R$ ${(item.preco.centavos / CENTAVOS_POR_REAL).toFixed(CASAS).replace('.', ',')})${item.descricao ? `: ${item.descricao}` : ''}`,
      ),
    ].join('\n');
  const DESCRICAO_TIPICA = 'Descrição do produto com detalhes de uso, material e garantia. '.repeat(
    REPETICOES,
  );
  const cinquenta = Array.from({ length: CINQUENTA }, (_, i) => ({
    nome: `Produto ${i}`,
    descricao: DESCRICAO_TIPICA,
    preco: { centavos: PRECO_BASE + i, aPartirDe: false },
  }));

  it('50 itens com descrição longa: o bloco novo cabe no teto e gasta menos', () => {
    const antes = tokensEstimados(blocoAntigo(cinquenta));
    const depois = tokensEstimados(blocoDoCatalogo(cinquenta).join('\n'));

    expect(depois).toBeLessThan(antes);
    expect(depois).toBeLessThanOrEqual(L.CARACTERES / L.CARACTERES_POR_TOKEN + FOLGA_DE_TOKENS);
  });

  it('item com composição: a linha cresce só o necessário', () => {
    const semComposicao = { ...KIT_PRO, composicao: [], prazo: undefined };

    expect(
      tokensEstimados(linhaDoItem(KIT_PRO)) - tokensEstimados(linhaDoItem(semComposicao)),
    ).toBeLessThan(TOKENS_A_MAIS_DA_COMPOSICAO);
  });
});

describe('fonte de autoridade: trava (AJ09), precedência (AJ08) e regra de preço (VEN-04)', () => {
  const fontes = montarFontesDaTrava({ contexto: CONTEXTO, catalogo: [KIT_PRO], historico: [] });

  it('o texto do item tem uma afirmação por frase', () => {
    expect(textoDoItemParaFontes(KIT_PRO)).toBe(
      'Kit Pro: Kit completo para escritório. Kit Pro inclui Ar-condicionado. Kit Pro inclui Instalação. ' +
        'Suporte estendido é opcional no Kit Pro, cobrado à parte: R$ 50,00. Kit Pro não inclui Frete. ' +
        'Prazo do Kit Pro: 5 dias úteis.',
    );

    expect(textoDoItemParaFontes(LEGADO)).toBe('Plano A: Sob medida.');
    expect(descricaoDoItemParaFontes(LEGADO)).toBe('Sob medida');
  });

  it('afirmar o que o catálogo diz passa; preço do opcional e prazo também', () => {
    expect(conferirAfirmacoes('O ar-condicionado já vem incluso no Kit Pro.', fontes)).toEqual([]);

    expect(conferirAfirmacoes('O suporte estendido é cobrado à parte, R$ 50,00.', fontes)).toEqual(
      [],
    );

    expect(conferirAfirmacoes('A entrega leva 5 dias úteis.', fontes)).toEqual([]);
  });

  it('valor inventado e frete "grátis" não saem', () => {
    expect(conferirAfirmacoes('O Kit Pro sai por R$ 999,00.', fontes)).not.toEqual([]);
    expect(conferirAfirmacoes('O frete é grátis no Kit Pro.', fontes)).not.toEqual([]);
  });

  it('precedência: catálogo diz incluso e o documento diz não incluso → vale o catálogo', () => {
    const resultado = precedenciaDaRodada({
      contexto: CONTEXTO,
      catalogo: [KIT_PRO],
      conhecimento: {
        bloco: 'documentos',
        fontes: [],
        trechos: [
          { documentoId: 'd1', trechoId: 't1', texto: 'O Kit Pro custa R$ 1.500,00.' },
          {
            documentoId: 'd1',
            trechoId: 't2',
            texto: 'No Kit Pro o ar-condicionado não está incluso.',
          },
        ],
      },
      textoDoCliente: 'quanto custa o kit pro? tem ar-condicionado?',
    });

    expect(resultado.transbordar).toBe(false);
    expect(resultado.auditoria.vencedoras).toEqual({ preco: 'catalogo', composicao: 'catalogo' });
    expect(resultado.auditoria.trechosRetirados).toEqual(['d1#t1', 'd1#t2']);
  });

  it('regra de preço: preço normal (com especial) e opcional são do catálogo', () => {
    const especial = {
      ...KIT_PRO,
      preco: { centavos: KIT_ESPECIAL_CENTAVOS, aPartirDe: false },
      precoCheio: KIT_PRO_CENTAVOS,
    };

    expect(precosDoItem(especial)).toEqual([
      KIT_ESPECIAL_CENTAVOS,
      KIT_PRO_CENTAVOS,
      SUPORTE_CENTAVOS,
    ]);

    expect(
      precosProibidos('De R$ 1.200,00 por R$ 1.000,00; suporte +R$ 50,00.', {
        catalogo: [especial],
        autorizados: [],
      }),
    ).toEqual([]);

    expect(
      precosProibidos('Sai por R$ 900,00.', { catalogo: [especial], autorizados: [] }),
    ).toEqual([{ centavos: INVENTADO, motivo: 'fora_do_catalogo' }]);
  });

  describe('política de preço e mídias do item (S2-AJ02)', () => {
    const FOTO = '00000000-0000-4000-8000-0000000000f1';
    const comMidia = { ...KIT_PRO, midias: [FOTO] };

    it('item com ar-condicionado incluso: o prompt diz incluso, nunca opcional pago, e traz a foto', () => {
      const bloco = blocoDoCatalogo([comMidia]).join('\n');

      expect(bloco).toContain('inclui: Ar-condicionado, Instalação');
      expect(bloco).not.toMatch(/opcional:[^;]*Ar-condicionado/u);
      expect(bloco).toContain('Nunca ofereça como opcional pago o que está incluso.');
      expect(bloco).toContain(`arquivos para enviar (enviar_arquivo): ${FOTO}`);
      expect(bloco).toContain('envie junto o arquivo');
    });

    it('sem mídia, o prompt não menciona arquivo', () => {
      expect(blocoDoCatalogo([KIT_PRO]).join('\n')).not.toContain('enviar_arquivo');
    });

    it('após o diagnóstico: o valor fica na linha, com a ordem de perguntar antes', () => {
      const linha = linhaDoItem({ ...KIT_PRO, politicaPreco: 'apos_diagnostico' });

      expect(linha).toContain('só informe o preço depois de entender o que o cliente precisa');
      expect(linha).toContain('R$ 1.200,00');

      expect(
        blocoDoCatalogo([{ ...KIT_PRO, politicaPreco: 'apos_diagnostico' }]).join('\n'),
      ).toContain('Política de preço:');

      expect(precosDoItem({ ...KIT_PRO, politicaPreco: 'apos_diagnostico' })).toContain(
        KIT_PRO_CENTAVOS,
      );
    });

    it('ocultar: sem valor na linha, nem na fonte da trava, e nenhum preço autorizado', () => {
      const oculto = {
        ...KIT_PRO,
        politicaPreco: 'ocultar',
        preco: null,
        composicao: KIT_PRO.composicao.map((c) => ({ ...c, precoAdicionalCentavos: null })),
      };

      expect(linhaDoItem(oculto)).toContain('passe ao vendedor');
      expect(linhaDoItem(oculto)).not.toMatch(/R\$/u);
      expect(textoDoItemParaFontes(oculto)).not.toMatch(/R\$/u);
      expect(precosDoItem(oculto)).toEqual([]);
      expect(precosDoItem({ ...KIT_PRO, politicaPreco: 'ocultar' })).toEqual([]);

      expect(
        precosProibidos('Sai por R$ 1.200,00.', { catalogo: [oculto], autorizados: [] }),
      ).toEqual([{ centavos: KIT_PRO_CENTAVOS, motivo: 'fora_do_catalogo' }]);
    });
  });
});
